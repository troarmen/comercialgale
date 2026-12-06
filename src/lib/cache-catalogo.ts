import "server-only";
import { unstable_cache, updateTag } from "next/cache";

/**
 * Cache dos dados PÚBLICOS do catálogo (dez/2026).
 *
 * POR QUÊ: em 05/12/2026 a conta gratuita da Vercel estourou a cota de CPU
 * (4h09 de 4h) e o site ficou fora do ar até o upgrade. Cada página do
 * catálogo refazia, a cada visita — de gente ou de robô —, as mesmas
 * consultas de menu, marcas (com a lista inteira de produtos para contar),
 * vitrine, listagem e ficha do produto. Esses dados são iguais para qualquer
 * visitante; agora são lidos uma vez e reaproveitados.
 *
 * O QUE ENTRA: só leitura feita com `criarClientePublico()` (anônimo, sem
 * cookie). O que depende de QUEM está navegando — sessão, cadastro, PREÇO —
 * fica fora e continua sendo lido a cada requisição.
 *
 * QUANTO DURA: até o painel mexer no catálogo (cada action de produto,
 * cadastro, configuração e vitrine chama `renovarCatalogo()`, que apaga tudo
 * na hora) ou, no máximo, SEGUNDOS_CATALOGO — rede de segurança para mudança
 * feita direto no banco, como as migrações rodadas à mão.
 *
 * FALHA NÃO VAI PARA O CACHE: a função guardada LANÇA quando o banco
 * responde erro (o Next não guarda exceção), e `emCache` devolve o valor de
 * emergência só para aquela requisição — o mesmo comportamento de antes,
 * sem congelar uma lista vazia por cinco minutos.
 */

export const TAG_CATALOGO = "catalogo";
export const SEGUNDOS_CATALOGO = 300;

export function emCache<A extends unknown[], R>(
  nome: string,
  ler: (...args: A) => Promise<R>,
  emergencia: R,
): (...args: A) => Promise<R> {
  const guardada = unstable_cache(ler, ["catalogo", nome], {
    tags: [TAG_CATALOGO],
    revalidate: SEGUNDOS_CATALOGO,
  });
  return async (...args: A) => {
    try {
      return await guardada(...args);
    } catch (erro) {
      console.error(`[cache-catalogo] ${nome} falhou; sem cache nesta requisição:`, erro);
      return emergencia;
    }
  };
}

/** Lança o erro do Supabase para ele não ser guardado como resposta vazia. */
export function semErro<T>(r: { data: T; error: { message: string } | null }): T {
  if (r.error) throw new Error(r.error.message);
  return r.data;
}

/**
 * Apaga o cache do catálogo. Chamar em toda Server Action do painel que
 * muda o que a loja mostra (produto, categoria, subcategoria, marca, kit,
 * tamanho, configuração, vitrine). `updateTag` faz a próxima leitura já vir
 * do banco — quem salvou vê a mudança na loja imediatamente.
 */
export function renovarCatalogo() {
  updateTag(TAG_CATALOGO);
}
