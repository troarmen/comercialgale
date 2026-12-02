import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { BotaoVoltar } from "@/components/voltar";
import { numero, reais } from "@/lib/formato";
import { STATUS, dataCurta } from "@/lib/pedidos";
import { RegistroEmails } from "@/components/registro-emails";
import { exigirAdminPagina } from "@/lib/sessao";
import { criarClienteAdmin, criarClienteServidor } from "@/lib/supabase/server";
import { GerenciarAcesso } from "./acesso";
import { salvarCliente } from "./acoes";
import { FormularioCliente } from "./formulario";

export const metadata: Metadata = { title: "Cliente · Galé Comercial" };

export default async function PaginaCliente({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const supabase = await criarClienteServidor();

  const { data: cliente } = await supabase
    .from("clientes")
    .select(
      `id, nome, nome_fantasia, tipo_pessoa, status, documento, inscricao_estadual,
       rg, email, telefone1, telefone2, nome_contato, cep, logradouro, numero,
       complemento, bairro, cidade, uf, observacoes, pode_ver_precos, user_id,
       cliente_antigo, cadastrado_em`,
    )
    .eq("id", Number(id))
    .maybeSingle();

  if (!cliente) notFound();

  // O e-mail do LOGIN pode não ser o da ficha (ficha antiga com endereço
  // velho, ou "a@x; b@y"). É ele que vale no "esqueci minha senha".
  let emailLogin: string | null = null;
  if (cliente.user_id) {
    await exigirAdminPagina();
    const { data } = await criarClienteAdmin().auth.admin.getUserById(cliente.user_id);
    emailLogin = data.user?.email ?? null;
  }

  // Boas-vindas e convites de senha que o site mandou para este cliente.
  const { data: emails } = await supabase
    .from("log_atividades")
    .select("id, acao, created_at, detalhes")
    .eq("entidade", "clientes")
    .eq("entidade_id", String(cliente.id))
    .in("acao", ["email_enviado", "email_falhou"])
    .order("created_at", { ascending: false })
    .limit(10);

  const { data: pedidos } = await supabase
    .from("pedidos")
    .select("id, numero, status, total_atacado, total_pecas, criado_em")
    .eq("cliente_id", cliente.id)
    .order("criado_em", { ascending: false })
    .limit(10);

  const { count: totalPedidos } = await supabase
    .from("pedidos")
    .select("id", { count: "exact", head: true })
    .eq("cliente_id", cliente.id);

  const gastoTotal = (pedidos ?? []).reduce(
    (s, p) => s + Number(p.total_atacado ?? 0),
    0,
  );

  return (
    <div className="px-8 py-7">
      {/* Voltar devolve a lista com a busca, a página e a rolagem de antes;
          a trilha ao lado abre a lista do zero. */}
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <BotaoVoltar chave="clientes" padrao="/admin/clientes" />
        <nav className="text-sm text-suave">
          <Link href="/admin/clientes" className="transition hover:text-texto">
            Clientes
          </Link>
          <span className="px-1.5 text-tenue">/</span>
          <span className="text-texto">{cliente.nome}</span>
        </nav>
      </div>

      <header className="mb-5">
        <h1 className="text-2xl font-semibold tracking-tight text-texto">
          {cliente.nome}
        </h1>
        <p className="mt-1 text-sm text-suave">
          {cliente.tipo_pessoa === "juridica" ? "Pessoa jurídica" : "Pessoa física"}
          {cliente.cliente_antigo && " · cliente antigo da loja"}
          {totalPedidos ? ` · ${numero(totalPedidos)} pedidos` : " · nenhum pedido"}
          {cliente.cadastrado_em && ` · na casa desde ${dataCurta(cliente.cadastrado_em)}`}
        </p>
      </header>

      <div className="grid gap-5 lg:grid-cols-[1fr_20rem]">
        <div className="min-w-0">
          <FormularioCliente c={cliente} aoSalvar={salvarCliente} />
        </div>

        <aside className="space-y-5">
          <GerenciarAcesso
            clienteId={cliente.id}
            temLogin={!!cliente.user_id}
            email={cliente.email}
            emailLogin={emailLogin}
            podeVerPrecos={cliente.pode_ver_precos}
            status={cliente.status}
          />

          <section className="overflow-hidden rounded-xl border border-borda bg-superficie">
            <div className="border-b border-borda px-4 py-3">
              <h2 className="text-sm font-semibold text-texto">
                Últimos pedidos
              </h2>
              {!!totalPedidos && (
                <p className="mt-0.5 text-xs text-suave">
                  {numero(totalPedidos)} no total
                  {gastoTotal > 0 &&
                    ` · ${reais(gastoTotal)} nos ${Math.min(10, totalPedidos)} mais recentes`}
                </p>
              )}
            </div>
            {pedidos?.length ? (
              <ul className="divide-y divide-borda">
                {pedidos.map((p) => (
                  <li key={p.id}>
                    <Link
                      // `de`: o Voltar do pedido traz de volta a esta ficha
                      href={`/admin/pedidos/${p.id}?de=cliente-${cliente.id}`}
                      className="flex items-center justify-between gap-2 px-4 py-2.5 transition hover:bg-superficie-2"
                    >
                      <div className="min-w-0">
                        <div className="tabular-nums text-sm text-texto">
                          {p.numero}
                        </div>
                        <div className="text-xs text-suave">
                          {dataCurta(p.criado_em)} · {p.total_pecas} peças
                        </div>
                      </div>
                      <div className="shrink-0 text-right">
                        <div className="tabular-nums text-sm font-medium text-texto">
                          {reais(p.total_atacado)}
                        </div>
                        <div className="text-xs text-suave">
                          {STATUS[p.status].nome}
                        </div>
                      </div>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="px-4 py-6 text-center text-sm text-suave">
                Nenhum pedido ainda.
              </p>
            )}
          </section>

          <RegistroEmails
            linhas={emails ?? []}
            vazio="Nenhum e-mail registrado para este cliente (o registro começou em 25/11/2026)."
          />
        </aside>
      </div>
    </div>
  );
}
