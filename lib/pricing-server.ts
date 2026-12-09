import {getRuntimeDb} from '../db/runtime';
import defaults from './pricing-defaults.json';
import {calculatePrice} from './pricing-engine';
/** calculatePrice (lib/pricing-engine.ts) nunca é alterado aqui — só expomos, ao lado do
 *  resultado do motor, quando/por quem as taxas usadas (comissão/imposto/margem/frete) foram
 *  configuradas pela última vez, pra quem olhar uma simulação saber se são taxas recentes ou
 *  potencialmente desatualizadas (nenhuma validação de "quão velho é velho" — só o fato). */
export async function serverPrice(body:Record<string,unknown>){
 const row=await getRuntimeDb().prepare('SELECT data,updated_by,updated_at FROM pricing_settings WHERE id=1').first<{data:string;updated_by:string;updated_at:string}>();
 const result=calculatePrice(body,{...defaults,...(row?JSON.parse(row.data):{})});
 return {...result,rateConfigUpdatedAt:row?.updated_at||null,rateConfigUpdatedBy:row?.updated_by||null,rateConfigIsDefault:!row};
}
