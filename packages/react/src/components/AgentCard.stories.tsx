import type { Meta, StoryObj } from "@storybook/react";
import { fn } from "@storybook/test";
import { AgentCard } from "./AgentCard";

const meta = {
  title: "Components/AgentCard",
  component: AgentCard,
  args: {
    agent: {
      id: 1n,
      owner: "GA5VIZYCUM3IUZZNQTTB7YSLJSE5WZ2EI5EGWNLTWQ234SLSH45MPKX3",
      uri: "https://example.com/agents/1.json",
    },
  },
  argTypes: {
    // The JSON editor cannot represent the bigint `agent.id`.
    agent: { control: false },
    headingLevel: { control: "select", options: [1, 2, 3, 4, 5, 6] },
  },
} satisfies Meta<typeof AgentCard>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Without `onHire`, the card is read-only and has no button. */
export const ReadOnly: Story = {};

export const Hireable: Story = { args: { onHire: fn() } };

export const LongMetadataUri: Story = {
  args: {
    agent: {
      id: 18446744073709551615n,
      owner: "GA5VIZYCUM3IUZZNQTTB7YSLJSE5WZ2EI5EGWNLTWQ234SLSH45MPKX3",
      uri: "ipfs://bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi/agents/research/metadata.json",
    },
    onHire: fn(),
    style: { width: "20rem" },
  },
};

export const CustomStyle: Story = {
  args: {
    onHire: fn(),
    style: { background: "#f0f9ff", borderColor: "#0369a1", borderRadius: "1rem" },
  },
};
