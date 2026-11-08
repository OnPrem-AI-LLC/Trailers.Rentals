import { useEffect } from "react";

// The server writes each public page's <title> into the HTML it serves, which
// is what crawlers index. This keeps the tab title right after client-side
// navigation, when no server render happens.
export function usePageTitle(title: string | null | undefined): void {
  useEffect(() => {
    if (title) document.title = title;
  }, [title]);
}
