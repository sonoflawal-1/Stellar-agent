import type { Meta, StoryObj } from "@storybook/react";
import { expect, fn, userEvent, within } from "@storybook/test";
import { WalletConnectButton } from "./WalletConnectButton";

const ADDRESS = "GA5VIZYCUM3IUZZNQTTB7YSLJSE5WZ2EI5EGWNLTWQ234SLSH45MPKX3";

const meta = {
  title: "Components/WalletConnectButton",
  component: WalletConnectButton,
  args: { onConnect: fn(), onDisconnect: fn() },
  argTypes: {
    address: { control: "text" },
    balance: { control: "text" },
  },
} satisfies Meta<typeof WalletConnectButton>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Disconnected: Story = {};

export const Connecting: Story = { args: { isConnecting: true } };

export const Connected: Story = { args: { address: ADDRESS } };

export const ConnectedWithBalance: Story = {
  args: { address: ADDRESS, balance: "1,250.00 USDC" },
};

export const WalletPickerOpen: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: "Connect Wallet" }));
    await expect(canvas.getByRole("dialog", { name: "Select a Wallet" })).toBeVisible();
  },
};

export const AccountMenuOpen: Story = {
  args: { address: ADDRESS, balance: "1,250.00 USDC" },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    // The connected state only appears after mount, so wait for it.
    await userEvent.click(await canvas.findByRole("button", { name: /^Wallet connected/ }));
    await expect(canvas.getByRole("menu")).toBeVisible();
  },
};

export const CustomLabels: Story = {
  args: { labels: { connect: "Conectar billetera", connecting: "Conectando…" } },
};
