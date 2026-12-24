import { clearRunningPickyEnvironment } from "../platform/running-picky-environment.js";
import { isolateTestHome } from "./test-home.js";

// `vitest.config.ts` runs this in every test process before each test file.
clearRunningPickyEnvironment(process.env);
isolateTestHome();
