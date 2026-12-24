/** The mascot's visits to a spot: a new one replaces the last, and device control keeps it against everyone else. */
import { forgetAnnotationPointerTurn, startNextAnnotationPointer } from "./annotation-reducer";
import type { PointerTarget } from "./interaction-state";
import { deviceControlHoldsPointer, pointerTargetOf } from "./interaction-state";
import type { Reduction } from "./reduction";

export function applyPointerRequested(r: Reduction, { target }: { readonly target: PointerTarget }): void {
  const isDeviceControl = target.source === "deviceControl" || target.source === "deviceControlWaiting";
  if (deviceControlHoldsPointer(r.state) && !isDeviceControl) return r.record("staleEvent", "Skipped pointer visit while device control holds the mascot");
  forgetAnnotationPointerTurn(r);
  const previous = pointerTargetOf(r.state.pointer)?.id;
  if (previous !== undefined && previous !== target.id) r.emit({ type: "cancelPointerAnimation", pointerID: previous });
  r.state.pointer = { type: "requested", target };
  r.addOverlayReason("activePointerAnimation");
  r.emit({ type: "startPointerAnimation", target });
  r.record("stateChanged", "Pointer requested");
}

export function applyPointerCancelled(r: Reduction, { pointerID }: { readonly pointerID: string }): void {
  if (pointerTargetOf(r.state.pointer)?.id !== pointerID) return r.record("staleEvent", "Ignored stale pointer cancel");
  r.state.pointer = { type: "idle" };
  forgetAnnotationPointerTurn(r);
  r.removeOverlayReason("activePointerAnimation");
  r.emit({ type: "cancelPointerAnimation", pointerID });
  r.record("stateChanged", "Pointer cancelled");
}

export function applyPointerParked(r: Reduction, { pointerID }: { readonly pointerID: string }): void {
  const parks = r.state.activeAnnotationPointerID === pointerID && r.state.activeAnnotationPointerParksAtTarget && r.state.annotationPointerTurnActive;
  if (!parks) return r.record("staleEvent", "Ignored stale annotation pointer park");
  r.state.annotationPointerIsParked = true;
  r.record("stateChanged", "Annotation pointer parked");
}

export function applyPointerFinished(r: Reduction, { pointerID }: { readonly pointerID: string }): void {
  if (pointerTargetOf(r.state.pointer)?.id !== pointerID) return r.record("staleEvent", "Ignored stale pointer finish");
  const wasAnnotationVisit = r.state.activeAnnotationPointerID === pointerID;
  if (wasAnnotationVisit) {
    r.state.activeAnnotationPointerID = undefined;
    r.state.activeAnnotationPointerReturnsToCursor = true;
    r.state.annotationPointerIsParked = false;
    r.state.activeAnnotationPointerParksAtTarget = false;
  }
  r.state.pointer = { type: "idle" };
  startNextAnnotationPointer(r);
  if (r.state.activeAnnotationPointerID !== undefined) {
    return r.record("stateChanged", wasAnnotationVisit ? "Annotation pointer advanced" : "Standalone pointer finished; annotation pointer started");
  }
  r.removeOverlayReason("activePointerAnimation");
  r.record("stateChanged", "Pointer animation finished");
}
