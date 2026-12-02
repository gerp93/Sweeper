import { createContext, ReactNode, useContext, useEffect, useState } from 'react';

interface RightSidebarState {
  content: ReactNode;
  collapsed: boolean;
}

interface RightSidebarContextValue {
  state: RightSidebarState;
  setState: (state: RightSidebarState) => void;
  /** Phone layout only: whether the right-hand rail is showing as a bottom sheet. */
  sheetOpen: boolean;
  setSheetOpen: (open: boolean) => void;
}

const RightSidebarContext = createContext<RightSidebarContextValue | null>(null);

export function RightSidebarProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<RightSidebarState>({ content: null, collapsed: false });
  const [sheetOpen, setSheetOpen] = useState(false);
  return (
    <RightSidebarContext.Provider value={{ state, setState, sheetOpen, setSheetOpen }}>
      {children}
    </RightSidebarContext.Provider>
  );
}

export function useRightSidebarState(): RightSidebarState {
  const ctx = useContext(RightSidebarContext);
  return ctx?.state ?? { content: null, collapsed: false };
}

/**
 * On a phone the right-hand rail does not sit beside the page: it opens as a bottom sheet from a button on the page.
 * Layout reads this to show or hide it; the page that projected the content uses it to open and close it.
 */
export function useRightSidebarSheet(): [boolean, (open: boolean) => void] {
  const ctx = useContext(RightSidebarContext);
  return [ctx?.sheetOpen ?? false, ctx?.setSheetOpen ?? (() => {})];
}

/** Pages call this to project content into the persistent right-hand nav rail. */
export function useSetRightSidebar(content: ReactNode, collapsed: boolean) {
  const ctx = useContext(RightSidebarContext);
  useEffect(() => {
    ctx?.setState({ content, collapsed });
    return () => ctx?.setState({ content: null, collapsed: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [content, collapsed]);
}
