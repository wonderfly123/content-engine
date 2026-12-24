import type { ActionAttack, RouteAttack } from "./attacks";
import { actions } from "./attacks-actions";
import { routes as assetPeople } from "./attacks-asset-people";
import { routes as brands } from "./attacks-brands";
import { routes as content } from "./attacks-content";
import { routes as conversations } from "./attacks-conversations";
import { routes as inspiration } from "./attacks-inspiration";
import { routes as insights } from "./attacks-insights";
import { routes as mixed } from "./attacks-mixed";

export const ROUTE_ATTACKS: RouteAttack[] = [...brands, ...content, ...assetPeople,...insights, ...inspiration, ...conversations, ...mixed];
export const ACTION_ATTACKS: ActionAttack[] = actions;
