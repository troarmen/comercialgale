// Sem dependências de propósito: também roda no proxy (src/proxy.ts).

/**
 * O navegador mandou cookie de login do Supabase? (`sb-<projeto>-auth-token`,
 * às vezes partido em `.0`, `.1`…). Sem ele, a pessoa é visitante com certeza
 * e não há por que perguntar ao Supabase quem ela é — economiza uma ida ao
 * servidor de Auth em cada página vista por visitante e robô de busca.
 *
 * Com o cookie, NÃO dá para confiar só nele (pode estar vencido ou forjado):
 * quem decide continua sendo o `getUser()`.
 */
export function temCookieDeSessao(nomes: Iterable<{ name: string }>) {
  for (const { name } of nomes) {
    if (name.startsWith("sb-") && name.includes("-auth-token")) return true;
  }
  return false;
}
