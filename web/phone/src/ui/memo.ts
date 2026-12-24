/**
 * `memo` for Preact core: the wrapped component renders again only when a prop
 * changed (shallow, by identity). The same technique as `preact/compat`'s
 * `memo`, without pulling compat in: compat installs global vnode hooks that
 * change how every element's props are read.
 *
 * Props must be identity-stable for this to help: pass the message object the
 * projection already holds, strings, and callbacks that are created once.
 */
import { h, type Component, type FunctionComponent } from "preact";

export function memo<Props extends object>(component: FunctionComponent<Props>): FunctionComponent<Props> {
  function Memoized(this: Component<Props>, props: Props) {
    this.shouldComponentUpdate = shouldUpdate;
    return h(component, props);
  }
  Memoized.displayName = `Memo(${component.displayName ?? component.name})`;
  return Memoized as FunctionComponent<Props>;
}

function shouldUpdate(this: Component, next: object): boolean {
  return !shallowEqual(this.props as Record<string, unknown>, next as Record<string, unknown>);
}

export function shallowEqual(left: Record<string, unknown>, right: Record<string, unknown>): boolean {
  if (left === right) return true;
  const leftKeys = Object.keys(left);
  if (leftKeys.length !== Object.keys(right).length) return false;
  for (const key of leftKeys) {
    if (!Object.is(left[key], right[key])) return false;
  }
  return true;
}
