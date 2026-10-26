// Extract a verified positive cost; never replace a valid cost with zero on failure.
export function extractBlingCost(product:Record<string,unknown>,expectedId:string,expectedSku:string){
 if(String(product.id)!==expectedId)throw new Error('Produto retornado não corresponde ao vínculo do Bling.');
 if(expectedSku&&String(product.codigo??'').trim()!==expectedSku.trim())throw new Error('SKU do Bling diverge do cadastro. Revise o vínculo.');
 const supplier=product.fornecedor as Record<string,unknown>|undefined;
 const raw=product.precoCusto??product.custo??supplier?.precoCusto;
 const cost=Number(raw);
 if(!Number.isFinite(cost)||cost<=0)throw new Error('Custo ausente ou inválido no Bling. O custo anterior foi preservado.');
 return cost;
}
