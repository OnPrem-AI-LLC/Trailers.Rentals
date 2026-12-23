/** Scrolls to the section named in the address (#trailers). False when it is not on the page. */
export function scrollToHash(): boolean {
  const id = window.location.hash.slice(1);
  const target = id ? document.getElementById(id) : null;
  target?.scrollIntoView();
  return !!target;
}
