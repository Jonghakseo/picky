/** The plan limits of the Statistics page. `&limits` puts them on its AI usage tab, `&limits=accounts` with several accounts, `&pins` with the Mac's check box. */
import type { JSX } from "preact";
import "../../src/hub/limits/limits.css";
import { PlanLimits } from "../../src/hub/limits/PlanLimits";
import { expose } from "./expose";
import { limitsActions, limitsLoader, limitsPins, limitsWorld, oneAccount, severalAccounts } from "./limits-fixture";

expose({ limitsWorld, limitsLoader, oneAccount, severalAccounts });

const hasPins = new URLSearchParams(location.search).has("pins");

export const Limits = ({ isActive }: { isActive: boolean }): JSX.Element => <PlanLimits data={limitsLoader.state.value} actions={limitsActions} isActive={isActive} now={() => limitsWorld.now} {...(hasPins ? { pins: limitsPins } : {})} />;
