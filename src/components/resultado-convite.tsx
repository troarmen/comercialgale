"use client";

import { useState } from "react";

/**
 * Resultado de "criar login" / "reenviar link" no painel.
 *
 * E-mail saiu: só confirma. Não saiu: mostra o link para o Arthur copiar e
 * mandar por WhatsApp — o link vale 24 horas e funciona uma vez.
 *
 * Para lojista vem também a SENHA PROVISÓRIA que foi no e-mail: quem não se
 * entende com o link entra com ela e o site pede a senha definitiva. Aparece
 * nos dois casos, para o Arthur poder ditar por telefone ou WhatsApp.
 */
function Provisoria({ senha, email, tom }: { senha: string; email: string; tom: string }) {
  const [copiada, setCopiada] = useState(false);
  return (
    <div className="mt-3 rounded-lg bg-superficie p-3">
      <p className="text-xs text-suave">
        Senha provisória de <span className="break-all">{email}</span> — vale 7
        dias e funciona uma vez. Ao entrar, o site pede para criar a senha
        definitiva.
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <span className="select-all font-mono text-lg font-semibold tracking-[0.2em] text-texto">
          {senha}
        </span>
        <button
          type="button"
          onClick={() => navigator.clipboard?.writeText(senha).then(() => setCopiada(true))}
          className={`h-8 rounded-lg border px-3 text-sm font-medium transition ${tom}`}
        >
          {copiada ? "Copiada" : "Copiar senha"}
        </button>
      </div>
    </div>
  );
}

export function ResultadoConvite({
  titulo,
  email,
  emailEnviado,
  link,
  senhaProvisoria,
  aoFechar,
}: {
  titulo: string;
  email: string;
  emailEnviado: boolean;
  link?: string;
  senhaProvisoria?: string;
  aoFechar?: () => void;
}) {
  const [copiado, setCopiado] = useState(false);

  if (emailEnviado) {
    return (
      <div role="status" className="rounded-xl border border-ok-texto/30 bg-ok-fundo p-4">
        <p className="text-sm font-semibold text-ok-texto">{titulo}</p>
        <p className="mt-1 text-sm text-ok-texto">
          Enviamos para <strong className="break-all font-semibold">{email}</strong> o
          link para criar a senha{senhaProvisoria ? " e uma senha provisória" : ""}. O
          link vale por 24 horas; se expirar, a pessoa usa &quot;Esqueci minha
          senha&quot; no login.
        </p>
        {senhaProvisoria && (
          <Provisoria
            senha={senhaProvisoria}
            email={email}
            tom="border-ok-texto/40 text-ok-texto hover:bg-ok-texto/10"
          />
        )}
        {aoFechar && (
          <button
            type="button"
            onClick={aoFechar}
            className="mt-3 h-9 rounded-lg px-3.5 text-sm text-ok-texto transition hover:bg-ok-texto/10"
          >
            Ok
          </button>
        )}
      </div>
    );
  }

  return (
    <div role="alert" className="rounded-xl border border-alerta-texto/30 bg-alerta-fundo p-4">
      <p className="text-sm font-semibold text-alerta-texto">{titulo}, mas o e-mail não saiu</p>
      {link ? (
        <>
          <p className="mt-1 text-sm text-alerta-texto">
            Copie o link abaixo e mande para {email} por WhatsApp. Ele vale por
            24 horas e funciona uma vez só.
          </p>
          <p className="mt-3 select-all break-all rounded-lg bg-superficie p-3 font-mono text-xs text-texto">
            {link}
          </p>
          <button
            type="button"
            onClick={() => {
              navigator.clipboard?.writeText(link).then(() => setCopiado(true));
            }}
            className="mt-3 h-9 rounded-lg border border-alerta-texto/40 px-3.5 text-sm font-medium text-alerta-texto transition hover:bg-alerta-texto/10"
          >
            {copiado ? "Copiado" : "Copiar link"}
          </button>
        </>
      ) : (
        <p className="mt-1 text-sm text-alerta-texto">
          O login foi criado. Tente mandar o link de novo daqui a pouco pelo botão de
          reenviar, ou peça para a pessoa usar &quot;Esqueci minha senha&quot; no login.
        </p>
      )}
      {senhaProvisoria && (
        <Provisoria
          senha={senhaProvisoria}
          email={email}
          tom="border-alerta-texto/40 text-alerta-texto hover:bg-alerta-texto/10"
        />
      )}
      {aoFechar && (
        <button
          type="button"
          onClick={aoFechar}
          className="mt-3 ml-2 h-9 rounded-lg px-3.5 text-sm text-alerta-texto transition hover:bg-alerta-texto/10"
        >
          Fechar
        </button>
      )}
    </div>
  );
}
