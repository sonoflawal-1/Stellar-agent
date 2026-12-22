import type { Meta, StoryObj } from "@storybook/react";
import type { JobStatus } from "marc-stellar-sdk";
import { JobStatusBadge } from "./JobStatusBadge";

// `JobStatus` is imported as a type only, so Storybook does not need a built SDK.
const status = (value: `${JobStatus}`) => value as JobStatus;

const meta = {
  title: "Components/JobStatusBadge",
  component: JobStatusBadge,
  argTypes: {
    status: {
      control: "select",
      options: ["Open", "Funded", "Submitted", "Completed", "Rejected", "Cancelled", "Disputed"],
    },
  },
} satisfies Meta<typeof JobStatusBadge>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Open: Story = { args: { status: status("Open") } };
export const Funded: Story = { args: { status: status("Funded") } };
export const Submitted: Story = { args: { status: status("Submitted") } };
export const Completed: Story = { args: { status: status("Completed") } };
export const Rejected: Story = { args: { status: status("Rejected") } };
export const Cancelled: Story = { args: { status: status("Cancelled") } };
export const Disputed: Story = { args: { status: status("Disputed") } };
