import {NextResponse} from "next/server";
import {requirePermission} from "../../../../lib/auth";
import {nuvemshopApi, nuvemshopFetch} from "../../../../lib/nuvemshop";

type AnyRecord=Record<string,unknown>;
const text=(v:unknown)=>typeof v==="object"&&v?String((v as AnyRecord).pt??(v as AnyRecord).es??(v as AnyRecord).en??""):String(v??"");

const SUBCATEGORIES=[
 "Pré-lavagem e Limpeza Pesada",
 "Shampoos e Lavagem",
 "Limpeza Interna e Higienização",
 "Proteção e Acabamento",
 "Polimento e Descontaminação",
 "Acessórios e Aplicadores",
 "Equipamentos e Ferramentas",
 "Ar-Condicionado e Aromatização",
 "Linha Profissional 5L",
];
const PARENT_NAME="Black Friday 2026";

/** Lista TODAS as categorias da loja, paginando (per_page=50) — GET /categories sem paginar
 *  só traz a primeira página, e a loja tem mais de 50 categorias cadastradas, então a
 *  checagem de idempotência abaixo precisa ver a lista inteira, não só a primeira página. */
async function listAllCategories(){
 const all:AnyRecord[]=[];
 let maxPage=1;
 for(let page=1;page<=maxPage;page++){
  const response=await nuvemshopFetch(`/categories?page=${page}&per_page=50`);
  if(!response.ok)throw new Error(`Falha ao listar categorias página ${page} (status ${response.status})`);
  if(page===1){
   const total=Number(response.headers.get("x-total-count"))||0;
   maxPage=Math.max(1,Math.ceil(total/50));
  }
  const body=(await response.json().catch(()=>[])) as AnyRecord[];
  all.push(...body);
 }
 return all;
}

/** Cria a estrutura de categorias da Black Friday 2026: 1 categoria pai + 9 subcategorias
 *  (as 8 de finalidade + "Linha Profissional 5L"). Não associa nenhum produto ainda —
 *  essa é só a estrutura base, pra depois associar os 153 SKUs mantendo as categorias
 *  originais (categories em PUT /products é array que substitui a lista inteira, então
 *  a associação real soma os IDs atuais + o novo, feita num passo separado). Idempotente:
 *  se a categoria pai já existir com esse nome, reaproveita em vez de duplicar. */
export async function POST(){
 try{
  const user=await requirePermission("preco_ecommerce");
  if(user.role!=="master")return NextResponse.json({error:"Só o usuário Master."},{status:403});

  // idempotência: procura se já existe uma categoria de topo com esse nome (lista completa)
  const existing=await listAllCategories();
  let parent=existing.find(c=>text(c.name)===PARENT_NAME);

  if(!parent){
   parent=await nuvemshopApi(`/categories`,{method:"POST",body:JSON.stringify({name:{pt:PARENT_NAME}})});
  }
  const parentId=parent.id as number;

  // subcategorias já existentes sob esse pai (evita duplicar em reexecução)
  const existingChildren=existing.filter(c=>(c.parent as number|null)===parentId);
  const childByName=new Map(existingChildren.map(c=>[text(c.name),c]));

  const created:AnyRecord[]=[];
  for(const name of SUBCATEGORIES){
   let child=childByName.get(name);
   if(!child){
    child=await nuvemshopApi(`/categories`,{method:"POST",body:JSON.stringify({name:{pt:name},parent:parentId})});
   }
   created.push({id:child.id,name});
  }

  return NextResponse.json({parentId,parentName:PARENT_NAME,subcategories:created});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"erro"},{status:500})}
}

/** Exclui uma categoria (e, pedindo todos os ids de uma vez, uma árvore pai+filhas) pelo id.
 *  Usado pra limpar duplicatas criadas por engano — nunca aponte pra uma categoria com
 *  produtos de verdade associados sem conferir antes via black-friday-audit. */
export async function DELETE(request:Request){
 try{
  const user=await requirePermission("preco_ecommerce");
  if(user.role!=="master")return NextResponse.json({error:"Só o usuário Master."},{status:403});
  const body=await request.json().catch(()=>({})) as {ids?:number[]};
  const ids=Array.isArray(body.ids)?body.ids:[];
  const deleted:number[]=[],failed:{id:number;error:string}[]=[];
  for(const id of ids){
   try{
    const response=await nuvemshopFetch(`/categories/${id}`,{method:"DELETE"});
    if(!response.ok&&response.status!==404)throw new Error(`status ${response.status}`);
    deleted.push(id);
   }catch(error){failed.push({id,error:error instanceof Error?error.message:"erro"})}
  }
  return NextResponse.json({deleted,failed});
 }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"erro"},{status:500})}
}
