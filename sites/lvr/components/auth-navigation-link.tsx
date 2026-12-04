"use client";

import type { AnchorHTMLAttributes, MouseEvent } from "react";

type AuthNavigationLinkProps = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "target" | "rel"> & {
  href: string;
};

/** Open authentication in a top-level browsing context, including embedded Sites. */
export default function AuthNavigationLink({ onClick, ...props }: AuthNavigationLinkProps) {
  function navigate(event: MouseEvent<HTMLAnchorElement>) {
    onClick?.(event);
    if (event.defaultPrevented) return;

    // Change the anchor synchronously, while its native click still has user
    // activation. Never ask a sandboxed parent to navigate or open a popup after
    // an async request. Before hydration, the ordinary new-tab link still works.
    const currentWindow = event.currentTarget.ownerDocument.defaultView;
    event.currentTarget.target = currentWindow && currentWindow.top === currentWindow.self ? "_self" : "_blank";
  }

  return <a {...props} target="_blank" rel="noopener noreferrer" onClick={navigate} />;
}
