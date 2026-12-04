"use server";

import { entrarComSenhaProvisoria } from "@/lib/senha-provisoria";

/**
 * Segunda tentativa do login: a senha normal falhou e o texto digitado tem
 * cara de senha provisória (a que vai no e-mail de criar senha). Se conferir,
 * a sessão já volta aberta e o site leva a pessoa a criar a senha definitiva.
 */
export async function entrarComProvisoria(email: string, senha: string) {
  return { ok: await entrarComSenhaProvisoria(String(email), String(senha)) };
}
