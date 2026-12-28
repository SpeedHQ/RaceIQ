/** Replaces properties for one test. Lives outside the package root, which would register a page. */
export function replaceGlobals() {
  const saved: { target: object; name: string; descriptor?: PropertyDescriptor }[] = [];
  return {
    define(target: object, name: string, value: unknown) {
      saved.push({ target, name, descriptor: Object.getOwnPropertyDescriptor(target, name) });
      Object.defineProperty(target, name, { value, configurable: true, writable: true });
    },
    restore() {
      for (const { target, name, descriptor } of saved.reverse()) {
        if (descriptor) Object.defineProperty(target, name, descriptor);
        else Reflect.deleteProperty(target, name);
      }
    },
  };
}
