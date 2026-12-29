type Probe = () => Promise<{ healthy: boolean }>;
const active = new WeakMap<Probe, Promise<boolean>>();

// Keep one outstanding operation per client even when the caller times out.
export async function ready(...checks: Probe[]): Promise<boolean> {
  const results = checks.map(check => {
    const pending = active.get(check);
    if (pending) return pending;
    const result = Promise.resolve().then(check).then(value => value.healthy, () => false)
      .finally(() => active.delete(check));
    active.set(check, result);
    return result;
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.all(results).then(values => values.every(Boolean)),
      new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), 2000); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
