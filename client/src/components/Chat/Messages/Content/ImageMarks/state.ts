/** What the picture's dialog has to know about the marks on it. */
export interface MarkingState {
  /** Dragging on the picture draws a box. */
  canMark: boolean;
  /** A box or a comment is open, so the dialog must not close on Escape or a background click. */
  isBusy: boolean;
  /** The list of comments is open beside the picture. */
  hasPanel: boolean;
}

export const NOT_MARKING: MarkingState = { canMark: false, isBusy: false, hasPanel: false };
