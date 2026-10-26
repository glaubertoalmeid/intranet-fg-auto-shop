import {calculatePrice,validatePriceConfig} from "../../../lib/pricing-engine";
import defaults from "../../../lib/pricing-defaults.json";
import { requirePermission } from "../../../lib/auth";
// @ts-ignore — Vite loads the attached HTML as a text asset.
import precificadorHtml from "../../../lib/precificador.html?raw";

export async function GET(){
  await requirePermission("preco_ecommerce");
  return new Response(precificadorHtml.replace("/* PANTERA_SHARED_PRICING */",()=>`const DEFAULT_CONFIG=${JSON.stringify(defaults)}; const validatePriceConfig=${validatePriceConfig.toString()}; const calculatePrice=${calculatePrice.toString()};`),{headers:{"content-type":"text/html; charset=utf-8","cache-control":"private, no-store","x-frame-options":"SAMEORIGIN"}});
}
