/** Which part of the example the address asks for. */
export const surface: string | null = new URLSearchParams(location.search).get("surface");
/** The second arrangement keeps its place in every address. */
export const custom: boolean = surface === "custom";
