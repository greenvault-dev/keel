// Who the example can send a report to. A role such as “the customer” stands for one of these people, so the question
// before sending always shows an address, and the name of a person it knows.
interface Person {
  name: string;
  address: string;
  /** What a message may call them, in English or German. */
  known: RegExp;
}
const people: readonly Person[] = [
  {
    name: "Mira",
    address: "mira@example.com",
    known:
      /^(?:mira(?: (?:in|from|aus|im|in der) \p{L}+(?: \p{L}+)?)?|(?:the |die |den )?(?:shift lead(?:er)?|schichtleit(?:ung|er|erin)))$/iu,
  },
  {
    name: "Noor",
    address: "noor@example.com",
    known: /^(?:noor|(?:the |die |den )?(?:customer|client|kund(?:e|en|in)))$/i,
  },
];

/** The name to send to, or the address that was given. Undefined for anybody the example has no address of. */
export function nameOf(to: string): string | undefined {
  const person = people.find(({ known }) => known.test(to));
  return person?.name ?? (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to) ? to : undefined);
}
/** The name with its address. */
export function addressed(name: string): string {
  const person = people.find((p) => p.name === name);
  return person ? `${name} · ${person.address}` : name;
}
