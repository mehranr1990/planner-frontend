import messages from "@/messages/en/personal.json";

/** Backend extensible strings get a localized fallback, never a raw enum heading. */
export function integrationStateKey(state:string){
  return Object.hasOwn(messages.integration.states,state)?`states.${state as keyof typeof messages.integration.states}` as const:"sourceState" as const;
}
export function integrationResourceKey(resource:string){
  return Object.hasOwn(messages.integration.resources,resource)?`resources.${resource as keyof typeof messages.integration.resources}` as const:"untitled" as const;
}
