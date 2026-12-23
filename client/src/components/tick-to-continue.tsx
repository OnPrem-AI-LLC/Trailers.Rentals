/** Under a form's button while the age box is empty: says why it cannot be pressed yet. */
export default function TickToContinue({ ticked }: { ticked: boolean }) {
  if (ticked) return null;
  return <p className="mt-2 text-center text-[0.9375rem] font-semibold">Tick the 18+ box to continue.</p>;
}
