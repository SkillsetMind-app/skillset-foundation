"use client";

import Image from "next/image";
import { useState } from "react";

export type Door = { src: string; name: string; body: string };

/** Four doors, one open at a time: by mouse, touch or keyboard. */
export function HomeDoors({ doors }: { doors: ReadonlyArray<Door> }) {
  const [open, setOpen] = useState(0);

  return (
    <ul className="sh-doors__row">
      {doors.map((door, index) => (
        <li key={door.src} className={`sh-door ${index === open ? "is-open" : ""}`}>
          <button
            type="button"
            aria-expanded={index === open}
            onPointerEnter={(event) => {
              if (event.pointerType === "mouse") setOpen(index);
            }}
            onFocus={() => setOpen(index)}
            onClick={() => setOpen(index)}
          >
            <Image src={door.src} alt="" fill sizes="(min-width: 761px) 560px, 100vw" />
            <span>
              <b>{door.name}</b>
              <em>{door.body}</em>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
