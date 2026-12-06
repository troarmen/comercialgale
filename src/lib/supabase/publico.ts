import "server-only";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "./tipos";

/**
 * Cliente ANÔNIMO, sem cookie e sem sessão — o banco o vê como um visitante
 * qualquer. É o único cliente permitido dentro do cache do catálogo
 * (src/lib/cache-catalogo.ts): o que ele lê é igual para todo mundo, então
 * pode ser guardado e servido a qualquer pessoa.
 *
 * Por construção ele não enxerga preço: a view `precos_visiveis` devolve zero
 * linhas para o anônimo, e as colunas de preço de `produtos` nem são
 * concedidas a ele. Mesmo assim, as funções em cache NUNCA consultam preço —
 * preço é sempre lido por requisição, com a sessão de quem está navegando.
 */
export function criarClientePublico() {
  return createClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false } },
  );
}

export { temCookieDeSessao } from "./cookie-sessao";
