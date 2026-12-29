// Which controls of a long list are stops of the Tab key.

import { type Context, createContext, useContext } from "react";

/** False for the controls of a list item that the arrow keys lead to instead. */
export const TabStop: Context<boolean> = createContext(true);
/** For the `tabIndex` of a control that can stand in such an item. */
export function useTabStop(): -1 | undefined {
  return useContext(TabStop) ? undefined : -1;
}
