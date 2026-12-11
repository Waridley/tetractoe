const ADJECTIVES = [
  "amber",
  "azure",
  "brave",
  "bronze",
  "calm",
  "clever",
  "copper",
  "coral",
  "crimson",
  "dusky",
  "ember",
  "emerald",
  "fern",
  "fierce",
  "frosted",
  "gentle",
  "golden",
  "hazel",
  "indigo",
  "ivory",
  "jade",
  "keen",
  "lucky",
  "lunar",
  "maple",
  "misty",
  "mossy",
  "noble",
  "opal",
  "pale",
  "quiet",
  "rapid",
  "rosy",
  "ruby",
  "sandy",
  "scarlet",
  "silver",
  "snowy",
  "solar",
  "steady",
  "stormy",
  "swift",
  "teal",
  "tidal",
  "velvet",
  "vivid",
  "warm",
  "wild",
  "winter",
  "yellow",
] as const;

const NOUNS = [
  "badger",
  "beetle",
  "bison",
  "camel",
  "cougar",
  "crane",
  "crow",
  "dolphin",
  "elk",
  "falcon",
  "fox",
  "gazelle",
  "gecko",
  "gibbon",
  "hare",
  "hedgehog",
  "heron",
  "ibex",
  "jaguar",
  "koala",
  "lemur",
  "lizard",
  "lynx",
  "magpie",
  "marten",
  "meerkat",
  "mole",
  "moose",
  "moth",
  "narwhal",
  "ocelot",
  "otter",
  "owl",
  "panda",
  "panther",
  "parrot",
  "penguin",
  "puffin",
  "quail",
  "rabbit",
  "raccoon",
  "raven",
  "salmon",
  "seal",
  "sparrow",
  "squirrel",
  "stag",
  "swan",
  "tiger",
  "toucan",
  "turtle",
  "viper",
  "walrus",
  "weasel",
  "whale",
  "wolf",
  "wren",
  "yak",
  "zebra",
] as const;

function pick(words: readonly string[]): string {
  const value = crypto.getRandomValues(new Uint32Array(1))[0];
  return words[value % words.length];
}

function capitalize(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

/**
 * Generated display names are deliberately human-readable: a random adjective
 * and animal noun, in the spirit of familiar human-readable naming schemes. The key
 * fingerprint remains the unambiguous internal identifier; display names are
 * local labels and are not guaranteed to be unique.
 */
export function generateDisplayName(): string {
  return `${capitalize(pick(ADJECTIVES))} ${capitalize(pick(NOUNS))}`;
}

/**
 * A stable word-based fallback for a peer whose profile is unavailable. It is
 * derived from the fingerprint so the same peer does not appear under a new
 * random name on each refresh, and it avoids exposing the raw hex fingerprint
 * as a display name.
 */
export function fallbackDisplayName(fingerprint: string): string {
  let hash = 0;
  for (let index = 0; index < fingerprint.length; index += 1) {
    hash = (hash * 31 + fingerprint.charCodeAt(index)) >>> 0;
  }

  const adjective = ADJECTIVES[hash % ADJECTIVES.length];
  const noun = NOUNS[Math.floor(hash / ADJECTIVES.length) % NOUNS.length];
  return `${capitalize(adjective)} ${capitalize(noun)}`;
}
