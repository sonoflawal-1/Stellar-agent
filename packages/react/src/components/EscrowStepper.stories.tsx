import type { Meta, StoryObj } from "@storybook/react";
import { EscrowStepper } from "./EscrowStepper";

const meta = {
  title: "Components/EscrowStepper",
  component: EscrowStepper,
  args: { style: { width: "28rem" } },
  argTypes: {
    currentStep: { control: { type: "number", min: 0 } },
  },
} satisfies Meta<typeof EscrowStepper>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Funded: Story = { args: { currentStep: 0 } };
export const Submitted: Story = { args: { currentStep: 1 } };
export const Completed: Story = { args: { currentStep: 2 } };

/** A `currentStep` past the last index marks every step as done. */
export const AllStepsDone: Story = { args: { currentStep: 3 } };

export const CustomSteps: Story = {
  args: {
    currentStep: 2,
    steps: ["Funded", "Submitted", "Disputed", "Resolved"],
    style: { width: "36rem" },
  },
};
