// @ts-ignore — Vite carrega o HTML anexado como texto puro.
import part1 from "./content-1.html?raw";
// @ts-ignore
import part2 from "./content-2.html?raw";
// @ts-ignore
import part3 from "./content-3.html?raw";

const parts:Record<string,string>={"1":part1,"2":part2,"3":part3};

/** Serve o HTML/CSS/JS da vitrine da Black Friday 2026 (dividido em 3 blocos — o campo
 *  de Código da NuvemShop trunca em 50.000 caracteres) como texto puro, pra ser buscado
 *  via fetch() de dentro do editor de tema (outra origem) e colado no campo de código.
 *  Público e sem CORS restrito de propósito: esse conteúdo está prestes a ficar público
 *  na própria loja de qualquer forma. Rota temporária — remover depois de colar os 3
 *  blocos na NuvemShop. */
export async function GET(request:Request){
 const url=new URL(request.url);
 const part=url.searchParams.get("part")||"1";
 const body=parts[part];
 if(!body)return new Response("parte inválida, use ?part=1, 2 ou 3",{status:400});
 return new Response(body,{headers:{"content-type":"text/plain; charset=utf-8","cache-control":"no-store","access-control-allow-origin":"*"}});
}
