export type MeasureField="weight"|"width"|"length"|"height";

function decimal(value:unknown){
 const raw=String(value??"").trim().replace(/\s/g,"");
 const normalized=raw.includes(",")?raw.replace(/\./g,"").replace(",","."):raw;
 const parsed=Number(normalized);
 return Number.isFinite(parsed)&&parsed>0?parsed:0;
}

// Canonical storage: kilograms and centimetres. Never infer units from magnitude.
export function listingMeasure(field:MeasureField,value:unknown,unit?:string){
 const canonical=field==="weight"?"kg":"cm";
 const source=unit??canonical;
 if(!(field==="weight"?["kg","g"]:["cm","mm","m"]).includes(source))throw new Error("Unidade de medida inválida.");
 const factor=source==="g"?0.001:source==="mm"?0.1:source==="m"?100:1;
 return Math.round(decimal(value)*factor*1000)/1000;
}
