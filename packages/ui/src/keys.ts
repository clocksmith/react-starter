type ModifierEvent = {
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly target: EventTarget | null;
};

/**
 * True when the platform's main shortcut modifier is held: Cmd on Apple platforms, Ctrl elsewhere.
 * Takes a React or a native event. The platform is read from the window of the event's target.
 */
export function isPrimaryModifier(event: ModifierEvent): boolean {
  const target = event.target as { readonly ownerDocument?: Document | null } | null;
  const platform = target?.ownerDocument?.defaultView?.navigator.platform ?? '';
  const apple = /mac|iphone|ipad/i.test(platform);
  return apple ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
}

type ComposingEvent = {
  readonly keyCode: number;
  readonly isComposing?: boolean;
  readonly nativeEvent?: { readonly isComposing?: boolean };
};

/**
 * True for a key press that belongs to an input method, including the Enter that confirms a
 * composition. Such a key must never submit, commit or navigate. Takes a React or a native event.
 * Safari reports the confirming Enter after `compositionend` with only `keyCode` 229 to tell it
 * apart.
 */
export function isComposingKey(event: ComposingEvent): boolean {
  return (event.isComposing ?? event.nativeEvent?.isComposing ?? false) || event.keyCode === 229;
}
