import { createContext, type ReactNode, type RefObject, useContext } from "react";

interface StepFrameContextValue {
  step: number;
  total: number;
  titleRef: RefObject<HTMLHeadingElement | null>;
  /** Back and Next, shown under the question. */
  navigation: ReactNode;
  /** Shown under the controls while old recordings must move first. */
  notice: ReactNode;
  /** Where a step with its own form puts the button that continues. */
  submitContainer: HTMLElement | null;
  next: () => void;
}

export const StepFrameContext = createContext<StepFrameContextValue>({
  step: 0,
  total: 0,
  titleRef: { current: null },
  navigation: null,
  notice: null,
  submitContainer: null,
  next: () => {},
});

export const useStepFrame = () => useContext(StepFrameContext);
