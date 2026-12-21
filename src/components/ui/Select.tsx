import type { ComponentProps } from "react";
import { INPUT_CLASS } from "@/components/ui/Input";

// The one dropdown on the public pages: the quiz, the booking form, the
// sign-up page's player fields and the filters on /programs. It is the text
// field's own box (INPUT_CLASS), so a dropdown and the field beside it match,
// with two things the browser's dropdown gets wrong: the arrow is drawn, as
// far from the edge as the words are, and an answer too long for the box ends
// in an ellipsis, never a sliced letter.

/**
 * The list's own rows are navy: a browser that paints them from the box would
 * lay white/5 over white, under white words.
 */
export const SELECT_CLASS =
  `${INPUT_CLASS} min-h-[44px] appearance-none truncate pr-10 ` +
  "[&_optgroup]:bg-[#061427] [&_option]:bg-[#061427]";

const ARROW_CLASS = "pointer-events-none absolute right-4 top-1/2 h-4 w-4 -translate-y-1/2 text-white/60";

// Two dropdowns that share a phone's row (/programs) show their answer whole:
// less padding and a closer arrow below md, and 14px words under 375 wide.
// From 375, the width iPhones start at, the words are 16px like every field's;
// anything smaller makes Safari zoom the page on a tap.
const TIGHT_FIELD = "max-md:pl-3 max-md:pr-7 max-[374px]:text-sm";
const TIGHT_ARROW = "max-md:right-2.5";

type SelectProps = Omit<ComponentProps<"select">, "className"> & {
  /** Set where two dropdowns share a phone's row. */
  tight?: boolean;
};

export function Select({ tight = false, ...props }: SelectProps) {
  return (
    <div className="relative">
      <select {...props} className={tight ? `${SELECT_CLASS} ${TIGHT_FIELD}` : SELECT_CLASS} />
      <svg
        aria-hidden="true"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.75}
        className={tight ? `${ARROW_CLASS} ${TIGHT_ARROW}` : ARROW_CLASS}
      >
        <path strokeLinecap="round" strokeLinejoin="round" d="M4 6l4 4 4-4" />
      </svg>
    </div>
  );
}
