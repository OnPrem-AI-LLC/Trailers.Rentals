import { Button } from "@/components/ui/button";
import { SectionLink } from "@/components/brand";

/** For a visitor on an account page who has not rented yet: the way to the trailers. */
export default function NewHere() {
  return (
    <div className="mt-4 text-center">
      <Button asChild variant="outline" size="lg" className="w-full px-4">
        <SectionLink href="/#trailers">New here? Pick a trailer</SectionLink>
      </Button>
      <p className="mt-2 text-[0.9375rem]">You do not need an account to apply.</p>
    </div>
  );
}
