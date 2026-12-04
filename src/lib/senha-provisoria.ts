import "server-only";
import { randomBytes, randomInt, scryptSync, timingSafeEqual } from "node:crypto";
import { criarClienteAdmin, criarClienteServidor } from "@/lib/supabase/server";

/**
 * Senha provisória do lojista (pedido do cliente, dez/2026): muita gente não
 * consegue usar o link de criar senha — expira, abre em outro aparelho, a
 * pessoa não entende o passo. Agora todo e-mail de senha leva, junto do link,
 * uma senha provisória: entra com ela no login normal e o site OBRIGA a
 * criar a senha definitiva antes de qualquer outra página.
 *
 * COMO FUNCIONA, e por quê assim:
 *   • a provisória NÃO substitui a senha de verdade. Ela fica ao lado, só o
 *     hash, no `app_metadata` do usuário no Auth (que só a chave mestra
 *     escreve). Se substituísse, qualquer um que soubesse o e-mail de um
 *     lojista pediria "Esqueci minha senha" e derrubaria a senha dele;
 *   • vale 7 dias, funciona UMA vez e some depois de 5 tentativas erradas;
 *   • pedir outra invalida a anterior;
 *   • só para lojista: equipe (admin/colaborador) continua só com o link —
 *     a chave do painel não viaja em e-mail;
 *   • sem tabela nova: nada a migrar no banco de produção.
 *
 * Ao entrar com ela: marca `trocar_senha` no app_metadata, apaga a
 * provisória e abre a sessão. O proxy (src/proxy.ts) vê a marca e manda toda
 * navegação para /definir-senha até a senha nova ser salva.
 *
 * NUNCA importe em código de navegador (usa a service_role).
 */

export const DIAS_PROVISORIA = 7;
const MAX_TENTATIVAS = 5;

// Sem 0/O, 1/I/L: a pessoa vai ler num e-mail e digitar no celular.
const ALFABETO = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const TAMANHO = 8;

type Guardada = { h: string; s: string; exp: number; t: number };

function normalizar(digitado: string) {
  return digitado.replace(/[\s-]/g, "").toUpperCase();
}

/** O que foi digitado tem cara de senha provisória? (evita consulta à toa) */
export function pareceProvisoria(digitado: string) {
  const d = normalizar(digitado);
  return d.length === TAMANHO && [...d].every((c) => ALFABETO.includes(c));
}

function hash(codigo: string, sal: string) {
  return scryptSync(codigo, Buffer.from(sal, "hex"), 32).toString("hex");
}

function lerGuardada(appMetadata: unknown): Guardada | null {
  const g = (appMetadata as { senha_provisoria?: unknown } | null)?.senha_provisoria;
  if (!g || typeof g !== "object") return null;
  const o = g as Record<string, unknown>;
  if (typeof o.h !== "string" || typeof o.s !== "string" || typeof o.exp !== "number") return null;
  return { h: o.h, s: o.s, exp: o.exp, t: typeof o.t === "number" ? o.t : 0 };
}

/**
 * Cria (ou troca) a senha provisória de um LOJISTA e devolve o texto para ir
 * no e-mail. Devolve null para equipe, usuário desativado ou qualquer falha —
 * quem chama manda o e-mail só com o link, como antes.
 */
export async function criarSenhaProvisoria(userId: string): Promise<string | null> {
  try {
    const admin = criarClienteAdmin();
    const { data: perfil } = await admin
      .from("profiles")
      .select("role, ativo")
      .eq("id", userId)
      .maybeSingle();
    if (!perfil || perfil.role !== "cliente" || !perfil.ativo) return null;

    let codigo = "";
    for (let i = 0; i < TAMANHO; i++) codigo += ALFABETO[randomInt(ALFABETO.length)];
    const sal = randomBytes(16).toString("hex");
    const guardada: Guardada = {
      h: hash(codigo, sal),
      s: sal,
      exp: Date.now() + DIAS_PROVISORIA * 24 * 3600 * 1000,
      t: 0,
    };
    const { error } = await admin.auth.admin.updateUserById(userId, {
      app_metadata: { senha_provisoria: guardada },
    });
    if (error) throw error;
    return codigo;
  } catch (erro) {
    console.error("[senha provisória] não foi possível criar:", erro);
    return null;
  }
}

async function usuarioPorEmail(email: string) {
  const admin = criarClienteAdmin();
  for (let pagina = 1; pagina <= 20; pagina++) {
    const { data, error } = await admin.auth.admin.listUsers({ page: pagina, perPage: 1000 });
    if (error) throw error;
    const achado = data.users.find((u) => u.email?.toLowerCase() === email);
    if (achado) return achado;
    if (data.users.length < 1000) break;
  }
  return null;
}

/**
 * Login com a senha provisória. Chamado pelo formulário de entrar DEPOIS de a
 * senha normal falhar e só quando o texto tem cara de provisória. Em caso de
 * sucesso a sessão já fica aberta (cookie) e marcada para trocar a senha.
 */
export async function entrarComSenhaProvisoria(email: string, digitado: string): Promise<boolean> {
  if (!pareceProvisoria(digitado)) return false;
  try {
    const admin = criarClienteAdmin();
    const usuario = await usuarioPorEmail(email.trim().toLowerCase());
    if (!usuario?.email) return false;
    const guardada = lerGuardada(usuario.app_metadata);
    if (!guardada) return false;

    if (Date.now() > guardada.exp || guardada.t >= MAX_TENTATIVAS) {
      await admin.auth.admin.updateUserById(usuario.id, { app_metadata: { senha_provisoria: null } });
      return false;
    }

    const esperado = Buffer.from(guardada.h, "hex");
    const recebido = Buffer.from(hash(normalizar(digitado), guardada.s), "hex");
    if (esperado.length !== recebido.length || !timingSafeEqual(esperado, recebido)) {
      await admin.auth.admin.updateUserById(usuario.id, {
        app_metadata: { senha_provisoria: { ...guardada, t: guardada.t + 1 } },
      });
      return false;
    }

    // Certa: gasta a provisória e marca a troca obrigatória ANTES de abrir a
    // sessão, para o token já nascer com a marca.
    const { error: erroMarca } = await admin.auth.admin.updateUserById(usuario.id, {
      app_metadata: { senha_provisoria: null, trocar_senha: true },
    });
    if (erroMarca) throw erroMarca;

    // Abre a sessão com um token de uso único gerado e consumido aqui mesmo.
    // (Isso também invalida o link do e-mail — a pessoa já entrou.)
    const { data: link, error: erroLink } = await admin.auth.admin.generateLink({
      type: "recovery",
      email: usuario.email,
    });
    if (erroLink || !link.properties?.hashed_token) throw erroLink ?? new Error("sem token");
    const supabase = await criarClienteServidor();
    const { error: erroSessao } = await supabase.auth.verifyOtp({
      type: "recovery",
      token_hash: link.properties.hashed_token,
    });
    if (erroSessao) throw erroSessao;
    return true;
  } catch (erro) {
    console.error("[senha provisória] falha no login:", erro);
    return false;
  }
}

/** A pessoa precisa criar a senha definitiva antes de navegar? */
export function precisaTrocarSenha(appMetadata: unknown) {
  return (appMetadata as { trocar_senha?: unknown } | null)?.trocar_senha === true;
}

/** Senha nova salva: tira a marca (e qualquer provisória que tenha sobrado). */
export async function concluirTrocaDeSenha(userId: string) {
  const { error } = await criarClienteAdmin().auth.admin.updateUserById(userId, {
    app_metadata: { trocar_senha: null, senha_provisoria: null },
  });
  if (error) console.error("[senha provisória] não foi possível tirar a marca:", error.message);
  return !error;
}
