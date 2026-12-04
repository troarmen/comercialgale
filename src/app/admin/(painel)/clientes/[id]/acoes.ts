"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { enviarAvisoDeLiberacao } from "@/lib/email";
import { convidarComLink, linkSenhaLiberado } from "@/lib/links-senha";
import { exigirAdmin } from "@/lib/sessao";
import { criarClienteAdmin } from "@/lib/supabase/server";
import { normalizarDocumento } from "@/lib/validacao";

export type Resultado = {
  ok?: boolean;
  erro?: string;
  /** false = o e-mail não saiu; `link` vem junto para o Arthur repassar. */
  emailEnviado?: boolean;
  link?: string;
  /** Senha provisória que foi no e-mail — para repassar por WhatsApp/telefone. */
  senhaProvisoria?: string;
  /** Endereço para onde o link foi (o do login, que pode não ser o 1º da ficha). */
  para?: string;
};

const EMAIL = /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i;

function revalidar(id: number) {
  revalidatePath(`/admin/clientes/${id}`);
  revalidatePath("/admin/clientes");
}

export async function salvarCliente(
  _anterior: Resultado,
  form: FormData,
): Promise<Resultado> {
  const sessao = await exigirAdmin();
  if (!sessao) return { erro: "Sessão expirada. Entre novamente." };

  const id = Number(form.get("id"));
  const nome = String(form.get("nome") ?? "").trim();
  if (nome.length < 2) return { erro: "O nome é obrigatório." };

  const email = String(form.get("email") ?? "").trim().toLowerCase();
  if (email && !EMAIL.test(email)) return { erro: `E-mail inválido: ${email}` };

  const texto = (campo: string) =>
    String(form.get(campo) ?? "").trim() || null;

  const tipoPessoa =
    form.get("tipo_pessoa") === "juridica" ? ("juridica" as const) : ("fisica" as const);

  const campos = {
    nome,
    nome_fantasia: texto("nome_fantasia"),
    tipo_pessoa: tipoPessoa,
    status: String(form.get("status") ?? "ativo") as "ativo" | "inativo" | "incompleto",
    // CNPJ alfanumérico (2026) mantém as letras — ver src/lib/validacao.ts.
    documento: normalizarDocumento(tipoPessoa, texto("documento") ?? "") || null,
    inscricao_estadual: texto("inscricao_estadual"),
    rg: texto("rg"),
    email: email || null,
    telefone1: texto("telefone1"),
    telefone2: texto("telefone2"),
    nome_contato: texto("nome_contato"),
    cep: texto("cep"),
    logradouro: texto("logradouro"),
    numero: texto("numero"),
    complemento: texto("complemento"),
    bairro: texto("bairro"),
    cidade: texto("cidade"),
    uf: (texto("uf") ?? "").toUpperCase().slice(0, 2) || null,
    observacoes: texto("observacoes"),
    pode_ver_precos: form.get("pode_ver_precos") === "on",
  };

  // Situação ANTES de salvar: se o lojista se cadastrou com a liberação
  // automática desligada, ele já tem login e senha e espera a equipe ativar.
  // A passagem para Ativo é o momento de avisá-lo.
  const { data: antes } = await sessao.supabase
    .from("clientes")
    .select("status, user_id")
    .eq("id", id)
    .maybeSingle();

  const { error } = await sessao.supabase
    .from("clientes")
    .update(campos)
    .eq("id", id);

  if (error) return { erro: error.message };

  if (
    antes?.status === "incompleto" &&
    antes.user_id &&
    campos.status === "ativo" &&
    campos.pode_ver_precos &&
    campos.email
  ) {
    const para = campos.email;
    const quem = campos.nome_fantasia || nome;
    // Depois da resposta: o Arthur não espera o SMTP, e falha de e-mail não
    // desfaz a liberação.
    after(() => enviarAvisoDeLiberacao(para, quem));
  }

  await sessao.supabase.from("log_atividades").insert({
    user_id: sessao.user.id,
    acao: "editou",
    entidade: "cliente",
    entidade_id: String(id),
  });

  revalidar(id);
  return { ok: true };
}

/**
 * Cria o login do cliente no catálogo.
 *
 * Precisa da chave mestra porque a API de administração de usuários do
 * Supabase não é acessível com a chave pública. Só roda no servidor, e só
 * depois de confirmar que quem pediu é administrador.
 */
export async function criarAcesso(
  clienteId: number,
  email: string,
): Promise<Resultado> {
  const sessao = await exigirAdmin();
  if (!sessao) return { erro: "Sessão expirada. Entre novamente." };

  const limpo = email.trim().toLowerCase();
  if (!EMAIL.test(limpo)) return { erro: "E-mail inválido." };

  const { data: cliente } = await sessao.supabase
    .from("clientes")
    .select("id, nome, user_id")
    .eq("id", clienteId)
    .single();

  if (!cliente) return { erro: "Cliente não encontrado." };
  if (cliente.user_id) return { erro: "Este cliente já tem login." };

  // Login nasce SEM senha: o cliente recebe por e-mail o link para criar a
  // dele (ninguém mais dita senha provisória por telefone).
  const admin = criarClienteAdmin();
  const { data: criado, error } = await admin.auth.admin.createUser({
    email: limpo,
    email_confirm: true,
    user_metadata: { nome: cliente.nome },
    // O papel vai no app_metadata: só a service_role escreve ali. O
    // user_metadata o próprio usuário altera (migração 005).
    app_metadata: { role: "cliente" },
  });

  if (error || !criado.user) {
    const jaExiste = error?.message?.toLowerCase().includes("already");
    return {
      erro: jaExiste
        ? "Já existe um login com este e-mail. Use outro endereço ou vincule o cadastro existente."
        : (error?.message ?? "Não foi possível criar o login."),
    };
  }

  const { error: erroVinculo } = await sessao.supabase
    .from("clientes")
    .update({ user_id: criado.user.id, email: limpo, status: "ativo" })
    .eq("id", clienteId);

  if (erroVinculo) {
    // Não deixa usuário órfão no Auth se o vínculo falhar.
    await admin.auth.admin.deleteUser(criado.user.id);
    return { erro: `Login criado mas não vinculado: ${erroVinculo.message}` };
  }

  await sessao.supabase.from("log_atividades").insert({
    user_id: sessao.user.id,
    acao: "criou",
    entidade: "acesso_cliente",
    entidade_id: String(clienteId),
    detalhes: { email: limpo },
  });

  revalidar(clienteId);

  const convite = await convidarComLink(limpo, "acesso_liberado");
  if ("erro" in convite) {
    // O login existe e está vinculado; só o link falhou. O Arthur reenvia
    // pelo botão da ficha.
    return { ok: true, emailEnviado: false };
  }
  return { ok: true, ...convite };
}

export async function revogarAcesso(clienteId: number): Promise<Resultado> {
  const sessao = await exigirAdmin();
  if (!sessao) return { erro: "Sessão expirada. Entre novamente." };

  const { data: cliente } = await sessao.supabase
    .from("clientes")
    .select("user_id")
    .eq("id", clienteId)
    .single();

  if (!cliente?.user_id) return { erro: "Este cliente não tem login." };

  // O registro vai ANTES de apagar o login, e sem ele nada acontece: depois
  // da revogação a ficha fica Ativa e sem login, igual a uma ficha antiga, e
  // é este registro que impede o /cadastro do site de devolver o acesso
  // sozinho (ver vincularFichaAntiga em cadastro/acoes.ts).
  const { error: erroLog } = await sessao.supabase.from("log_atividades").insert({
    user_id: sessao.user.id,
    acao: "excluiu",
    entidade: "acesso_cliente",
    entidade_id: String(clienteId),
  });
  if (erroLog) return { erro: `Não foi possível registrar a revogação (${erroLog.message}). Nada foi alterado.` };

  const admin = criarClienteAdmin();
  const { error } = await admin.auth.admin.deleteUser(cliente.user_id);
  if (error) return { erro: error.message };

  // O cadastro e o histórico de pedidos permanecem; só o acesso sai.
  const { error: erroFicha } = await sessao.supabase
    .from("clientes")
    .update({ user_id: null })
    .eq("id", clienteId);
  if (erroFicha) {
    revalidar(clienteId);
    return { erro: `O login foi removido, mas a ficha não foi atualizada: ${erroFicha.message}` };
  }

  revalidar(clienteId);
  return { ok: true };
}

/**
 * Troca o e-mail do LOGIN (Supabase Auth) — o caso de quem veio do site
 * antigo com um endereço que não usa mais: o "esqueci minha senha" só
 * funciona com o e-mail do login, e a pessoa digita o atual.
 *
 * O e-mail novo já vale na hora (email_confirm), a ficha passa a ter só ele
 * (o velho só geraria e-mail devolvido) e o link para criar a senha vai
 * para o endereço novo.
 */
export async function trocarEmailDoLogin(
  clienteId: number,
  email: string,
): Promise<Resultado> {
  const sessao = await exigirAdmin();
  if (!sessao) return { erro: "Sessão expirada. Entre novamente." };

  const novo = email.trim().toLowerCase();
  if (!EMAIL.test(novo)) return { erro: "E-mail inválido." };

  const { data: cliente } = await sessao.supabase
    .from("clientes")
    .select("user_id, email")
    .eq("id", clienteId)
    .single();
  if (!cliente?.user_id) return { erro: "Este cliente não tem login." };

  const admin = criarClienteAdmin();
  const { data: atual } = await admin.auth.admin.getUserById(cliente.user_id);
  const antigo = atual.user?.email ?? null;
  if (antigo === novo) return { erro: "O login já usa este e-mail." };

  const { error } = await admin.auth.admin.updateUserById(cliente.user_id, {
    email: novo,
    email_confirm: true,
  });
  if (error) {
    const msg = error.message.toLowerCase();
    return {
      erro:
        msg.includes("already") || msg.includes("registered") || msg.includes("exists")
          ? "Já existe outro login com este e-mail. Procure esse endereço em Clientes antes de trocar."
          : error.message,
    };
  }

  const { error: erroFicha } = await sessao.supabase
    .from("clientes")
    .update({ email: novo })
    .eq("id", clienteId);

  await sessao.supabase.from("log_atividades").insert({
    user_id: sessao.user.id,
    acao: "editou",
    entidade: "acesso_cliente",
    entidade_id: String(clienteId),
    detalhes: { email_login_antes: antigo, email_login_depois: novo, email_ficha_antes: cliente.email },
  });

  revalidar(clienteId);

  if (erroFicha) {
    return { erro: `O login já usa ${novo}, mas a ficha não foi atualizada: ${erroFicha.message}` };
  }

  const convite = await convidarComLink(novo, "redefinir");
  if ("erro" in convite) return { ok: true, para: novo, emailEnviado: false };
  return { ok: true, para: novo, ...convite };
}

/**
 * Envia ao cliente o link para criar uma senha nova.
 *
 * Não usa resetPasswordForEmail: com PKCE, o link só funcionaria no navegador
 * de quem pediu — o do Arthur. Ver src/lib/links-senha.ts.
 */
export async function reenviarSenha(clienteId: number): Promise<Resultado> {
  const sessao = await exigirAdmin();
  if (!sessao) return { erro: "Sessão expirada. Entre novamente." };

  // O endereço vem do LOGIN, não do campo E-mail da ficha: ficha antiga pode
  // ter dois endereços ("a@x; b@y"), e o cadastro do site cria o login com o
  // que a pessoa digitou — que pode ser o segundo.
  const { data: cliente } = await sessao.supabase
    .from("clientes")
    .select("user_id")
    .eq("id", clienteId)
    .single();
  if (!cliente?.user_id) return { erro: "Este cliente não tem login." };
  const { data: usuario } = await criarClienteAdmin().auth.admin.getUserById(cliente.user_id);
  const email = usuario.user?.email;
  if (!email) return { erro: "Não encontramos o login deste cliente." };

  if (!(await linkSenhaLiberado(email))) {
    return { erro: "Um link foi enviado há menos de 1 minuto. Aguarde um pouco." };
  }
  const convite = await convidarComLink(email, "redefinir");
  if ("erro" in convite) return { erro: "Não encontramos login com este e-mail." };
  return { ok: true, para: email, ...convite };
}
