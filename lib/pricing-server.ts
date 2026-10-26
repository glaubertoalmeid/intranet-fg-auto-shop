import {getRuntimeDb} from '../db/runtime';
import defaults from './pricing-defaults.json';
import {calculatePrice} from './pricing-engine';
export async function serverPrice(body:Record<string,unknown>){
 const row=await getRuntimeDb().prepare('SELECT data FROM pricing_settings WHERE id=1').first<{data:string}>();
 return calculatePrice(body,{...defaults,...(row?JSON.parse(row.data):{})});
}
