// Same as happy-eyeballs-fetch.mjs with ORDER=v4first, after raising the per-address timeout the way a gateway fix could.
import net from "node:net";
net.setDefaultAutoSelectFamilyAttemptTimeout(Number(process.env.ATTEMPT_MS ?? 2000));
await import("./happy-eyeballs-fetch.mjs");
