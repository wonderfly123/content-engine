/** Every tool the connector offers. To add a tool file, import its list here and spread it in. */
import type { ToolDefinition } from "../registry";
import { adsTools } from "./ads";
import { analyticsTools } from "./analytics";
import { assetTools } from "./assets";
import { assetUploadTools } from "./asset-upload";
import { brandTools } from "./brand";
import { briefTools } from "./briefs";
import { carouselTools } from "./carousels";
import { cloudBuildTools } from "./cloud-build";
import { coreTools } from "./core";
import { engagementTools } from "./engagement";
import { inspirationTools } from "./inspiration";
import { organicTools } from "./organic";
import { musicTools } from "./music";
import { planTools } from "./plan";
import { postingTools } from "./posting";
import { problemTools } from "./problems";
import { reelsTools } from "./reels";
import { setupTools } from "./setup";

export const allTools: ToolDefinition[] = [...coreTools, ...assetTools, ...assetUploadTools, ...organicTools, ...briefTools, ...analyticsTools, ...engagementTools, ...brandTools, ...reelsTools, ...planTools, ...postingTools, ...cloudBuildTools, ...carouselTools, ...musicTools, ...setupTools, ...adsTools, ...problemTools, ...inspirationTools];
