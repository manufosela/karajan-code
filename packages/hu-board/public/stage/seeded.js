/** A seeded generator (Park and Miller's), in [0, 1): what is drawn with it is the same every time. */
export function seeded(seed) {
  let state = seed;
  return () => {
    state = (state * 48271) % 2147483647;
    return state / 2147483647;
  };
}
