// Lets Node scripts (the analytics benchmark) import server modules outside Next.js: the
// "server-only" marker package is bundled by Next and is not resolvable on its own.
import { registerHooks } from "node:module";
registerHooks({
  resolve(spec, ctx, next) {
    if (spec === "server-only") return { url: "data:text/javascript,export{}", shortCircuit: true };
    return next(spec, ctx);
  },
});
