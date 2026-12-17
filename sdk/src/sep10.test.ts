import { describe, it, expect, beforeEach } from 'vitest';
import { Keypair, TransactionBuilder, Networks, Account, Operation, Asset, BASE_FEE, Transaction } from '@stellar/stellar-sdk';
import {
  validateSep10Challenge,
  Sep10ValidationError,
  Sep10ErrorCode,
  Sep10ValidationOptions,
} from './sep10';

const SERVER_KEYPAIR = Keypair.random();
const CLIENT_KEYPAIR = Keypair.random();
const OTHER_CLIENT_KEYPAIR = Keypair.random();

const HOME_DOMAIN = 'example.com';
const NETWORK_PASSPHRASE = Networks.TESTNET;
const WEB_AUTH_DOMAIN = 'auth.example.com';

const DEFAULT_MAX_TIME_BOUND_WINDOW_SECONDS = 300;

interface ChallengeParams {
  homeDomain?: string;
  webAuthDomain?: string;
  networkPassphrase?: string;
  serverKeypair?: Keypair;
  clientAccount?: string;
  timeBounds?: { minTime?: number; maxTime?: number };
  signWithServer?: boolean;
  signWithClient?: boolean;
  signWithWrongKey?: boolean;
  omitTimeBounds?: boolean;
}

function buildChallenge(params: ChallengeParams = {}): string {
  const {
    homeDomain = HOME_DOMAIN,
    webAuthDomain = WEB_AUTH_DOMAIN,
    networkPassphrase = NETWORK_PASSPHRASE,
    serverKeypair = SERVER_KEYPAIR,
    clientAccount = CLIENT_KEYPAIR.publicKey(),
    timeBounds,
    signWithServer = true,
    signWithClient = false,
    signWithWrongKey = false,
    omitTimeBounds = false,
  } = params;

  const now = Math.floor(Date.now() / 1000);
  const minTime = timeBounds?.minTime ?? now - 60;
  const maxTime = timeBounds?.maxTime ?? now + 600;

  const account = new Account(serverKeypair.publicKey(), '1');

  const builder = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase,
  });

  if (!omitTimeBounds) {
    builder.addTimeBounds(minTime, maxTime);
  }

  builder.addOperation(
    Operation.manageData({
      name: `${homeDomain} auth`,
      value: Buffer.from('challenge-nonce').toString('base64'),
      source: clientAccount,
    }),
  );

  builder.addOperation(
    Operation.manageData({
      name: 'web_auth_domain',
      value: webAuthDomain,
      source: serverKeypair.publicKey(),
    }),
  );

  const transaction = builder.build();

  if (signWithServer) {
    transaction.sign(serverKeypair);
  }
  if (signWithClient) {
    transaction.sign(Keypair.fromPublicKey(clientAccount));
  }
  if (signWithWrongKey) {
    transaction.sign(Keypair.random());
  }

  return transaction.toXDR();
}

function defaultOptions(overrides: Partial<Sep10ValidationOptions> = {}): Sep10ValidationOptions {
  return {
    homeDomain: HOME_DOMAIN,
    networkPassphrase: NETWORK_PASSPHRASE,
    serverAccount: SERVER_KEYPAIR.publicKey(),
    expectedClientAccount: CLIENT_KEYPAIR.publicKey(),
    maxTimeBoundWindowSeconds: DEFAULT_MAX_TIME_BOUND_WINDOW_SECONDS,
    ...overrides,
  };
}

function expectSep10Error(fn: () => unknown, code: Sep10ErrorCode): Sep10ValidationError {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(Sep10ValidationError);
  const error = caught as Sep10ValidationError;
  expect(error.code).toBe(code);
  return error;
}

describe('validateSep10Challenge', () => {
  beforeEach(() => {
    // Ensure deterministic time window relative to "now" for each test.
    // No global state to reset; kept for clarity and future extensibility.
  });

  it('accepts a valid challenge', () => {
    const xdr = buildChallenge();
    const result = validateSep10Challenge(xdr, defaultOptions());

    expect(result).toBeDefined();
    expect(result.homeDomain).toBe(HOME_DOMAIN);
    expect(result.webAuthDomain).toBe(WEB_AUTH_DOMAIN);
    expect(result.clientAccount).toBe(CLIENT_KEYPAIR.publicKey());
    expect(result.serverAccount).toBe(SERVER_KEYPAIR.publicKey());
    expect(result.networkPassphrase).toBe(NETWORK_PASSPHRASE);
  });

  it('accepts a valid challenge when the client has also signed it', () => {
    const xdr = buildChallenge({ signWithClient: true });
    const result = validateSep10Challenge(xdr, defaultOptions());
    expect(result.clientAccount).toBe(CLIENT_KEYPAIR.publicKey());
  });

  describe('time bounds', () => {
    it('rejects an expired challenge (maxTime in the past)', () => {
      const now = Math.floor(Date.now() / 1000);
      const xdr = buildChallenge({
        timeBounds: { minTime: now - 600, maxTime: now - 1 },
      });

      expectSep10Error(
        () => validateSep10Challenge(xdr, defaultOptions()),
        Sep10ErrorCode.CHALLENGE_EXPIRED,
      );
    });

    it('rejects a challenge that is not yet valid (minTime in the future)', () => {
      const now = Math.floor(Date.now() / 1000);
      const xdr = buildChallenge({
        timeBounds: { minTime: now + 300, maxTime: now + 600 },
      });

      expectSep10Error(
        () => validateSep10Challenge(xdr, defaultOptions()),
        Sep10ErrorCode.CHALLENGE_NOT_YET_VALID,
      );
    });

    it('rejects a challenge whose time bounds exceed the allowed window', () => {
      const now = Math.floor(Date.now() / 1000);
      const xdr = buildChallenge({
        timeBounds: {
          minTime: now - 60,
          maxTime: now + DEFAULT_MAX_TIME_BOUND_WINDOW_SECONDS + 60,
        },
      });

      expectSep10Error(
        () => validateSep10Challenge(xdr, defaultOptions()),
        Sep10ErrorCode.TIME_BOUNDS_EXCEED_WINDOW,
      );
    });

    it('accepts a challenge whose time bounds are exactly at the allowed window boundary', () => {
      const now = Math.floor(Date.now() / 1000);
      const xdr = buildChallenge({
        timeBounds: {
          minTime: now - 60,
          maxTime: now + DEFAULT_MAX_TIME_BOUND_WINDOW_SECONDS,
        },
      });

      const result = validateSep10Challenge(xdr, defaultOptions());
      expect(result.clientAccount).toBe(CLIENT_KEYPAIR.publicKey());
    });

    it('rejects a challenge with no time bounds', () => {
      const xdr = buildChallenge({ omitTimeBounds: true });

      expectSep10Error(
        () => validateSep10Challenge(xdr, defaultOptions()),
        Sep10ErrorCode.MISSING_TIME_BOUNDS,
      );
    });

    it('rejects a challenge with an unbounded maxTime (maxTime = 0)', () => {
      const now = Math.floor(Date.now() / 1000);
      const xdr = buildChallenge({
        timeBounds: { minTime: now - 60, maxTime: 0 },
      });

      expectSep10Error(
        () => validateSep10Challenge(xdr, defaultOptions()),
        Sep10ErrorCode.MISSING_TIME_BOUNDS,
      );
    });
  });

  describe('home domain', () => {
    it('rejects a challenge with the wrong home domain', () => {
      const xdr = buildChallenge({ homeDomain: 'evil.example.com' });

      expectSep10Error(
        () => validateSep10Challenge(xdr, defaultOptions()),
        Sep10ErrorCode.INVALID_HOME_DOMAIN,
      );
    });

    it('rejects a challenge with the wrong web auth domain', () => {
      const xdr = buildChallenge({ webAuthDomain: 'evil.example.com' });

      expectSep10Error(
        () => validateSep10Challenge(xdr, defaultOptions()),
        Sep10ErrorCode.INVALID_WEB_AUTH_DOMAIN,
      );
    });

    it('accepts a challenge when no web auth domain is expected', () => {
      const xdr = buildChallenge();
      const result = validateSep10Challenge(
        xdr,
        defaultOptions({ expectedWebAuthDomain: undefined }),
      );
      expect(result.webAuthDomain).toBe(WEB_AUTH_DOMAIN);
    });
  });

  describe('network passphrase', () => {
    it('rejects a challenge signed for the wrong network passphrase', () => {
      const xdr = buildChallenge({ networkPassphrase: Networks.PUBLIC });

      expectSep10Error(
        () => validateSep10Challenge(xdr, defaultOptions()),
        Sep10ErrorCode.INVALID_NETWORK_PASSPHRASE,
      );
    });
  });

  describe('server signature', () => {
    it('rejects a challenge with a missing server signature', () => {
      const xdr = buildChallenge({ signWithServer: false });

      expectSep10Error(
        () => validateSep10Challenge(xdr, defaultOptions()),
        Sep10ErrorCode.INVALID_SERVER_SIGNATURE,
      );
    });

    it('rejects a challenge signed by the wrong server key', () => {
      const xdr = buildChallenge({ signWithWrongKey: true });

      expectSep10Error(
        () => validateSep10Challenge(xdr, defaultOptions()),
        Sep10ErrorCode.INVALID_SERVER_SIGNATURE,
      );
    });

    it('rejects a challenge when the server account does not match the expected server account', () => {
      const xdr = buildChallenge();
      const otherServer = Keypair.random().publicKey();

      expectSep10Error(
        () => validateSep10Challenge(xdr, defaultOptions({ serverAccount: otherServer })),
        Sep10ErrorCode.INVALID_SERVER_SIGNATURE,
      );
    });
  });

  describe('expected client account', () => {
    it('rejects a challenge with a mismatched expected client account', () => {
      const xdr = buildChallenge();

      expectSep10Error(
        () =>
          validateSep10Challenge(
            xdr,
            defaultOptions({ expectedClientAccount: OTHER_CLIENT_KEYPAIR.publicKey() }),
          ),
        Sep10ErrorCode.INVALID_CLIENT_ACCOUNT,
      );
    });

    it('accepts a challenge when no expected client account is provided', () => {
      const xdr = buildChallenge();
      const result = validateSep10Challenge(
        xdr,
        defaultOptions({ expectedClientAccount: undefined }),
      );
      expect(result.clientAccount).toBe(CLIENT_KEYPAIR.publicKey());
    });
  });

  describe('malformed input', () => {
    it('rejects malformed XDR input', () => {
      expectSep10Error(
        () => validateSep10Challenge('not-a-valid-xdr-string', defaultOptions()),
        Sep10ErrorCode.MALFORMED_TRANSACTION,
      );
    });

    it('rejects empty input', () => {
      expectSep10Error(
        () => validateSep10Challenge('', defaultOptions()),
        Sep10ErrorCode.MALFORMED_TRANSACTION,
      );
    });

    it('rejects a valid XDR that is not a transaction', () => {
      const envelope = TransactionBuilder.fromXDR(
        buildChallenge(),
        NETWORK_PASSPHRASE,
      ) as Transaction;
      const feeBumpLike = envelope.toEnvelope().toXDR('base64');

      // Corrupt the envelope by truncating it.
      const truncated = feeBumpLike.slice(0, Math.floor(feeBumpLike.length / 2));

      expectSep10Error(
        () => validateSep10Challenge(truncated, defaultOptions()),
        Sep10ErrorCode.MALFORMED_TRANSACTION,
      );
    });

    it('rejects a transaction that is not a SEP-10 challenge (no manageData operations)', () => {
      const account = new Account(SERVER_KEYPAIR.publicKey(), '1');
      const now = Math.floor(Date.now() / 1000);
      const tx = new TransactionBuilder(account, {
        fee: BASE_FEE,
        networkPassphrase: NETWORK_PASSPHRASE,
      })
        .addTimeBounds(now - 60, now + 600)
        .addOperation(
          Operation.payment({
            destination: CLIENT_KEYPAIR.publicKey(),
            asset: Asset.native(),
            amount: '1',
          }),
        )
        .build();
      tx.sign(SERVER_KEYPAIR);

      expectSep10Error(
        () => validateSep10Challenge(tx.toXDR(), defaultOptions()),
        Sep10ErrorCode.INVALID_CHALLENGE_STRUCTURE,
      );
    });
  });
});