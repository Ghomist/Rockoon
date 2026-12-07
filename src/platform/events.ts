import { EventsOn } from "@/wailsjs/runtime/runtime";

export type Event<T> = {
  payload: T;
};

export type UnlistenFn = () => void;

export async function listen<T>(
  event: string,
  handler: (event: Event<T>) => void
): Promise<UnlistenFn> {
  return EventsOn(event, (payload: T) => {
    handler({ payload });
  });
}
