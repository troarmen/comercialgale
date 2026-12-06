import { cookies } from "next/headers";
import { cache } from "react";
import { gruposDaBusca } from "@/lib/busca";
import { emCache, semErro } from "@/lib/cache-catalogo";
import { criarClientePublico, temCookieDeSessao } from "@/lib/supabase/publico";
import { criarClienteServidor } from "@/lib/supabase/server";

/**
 * Camada de dados do catálogo público.
 *
 * Dois tipos de leitura, separados de propósito (dez/2026):
 *
 *   • O QUE É IGUAL PARA TODOS — menu, marcas, listagens, ficha do produto,
 *     configurações públicas. Lido com o cliente anônimo e guardado em cache
 *     (src/lib/cache-catalogo.ts). O catálogo público é `ativo = true` para
 *     visitante e lojista igualmente (políticas "catalogo publico"), então
 *     a mesma resposta serve a qualquer um.
 *   • O QUE DEPENDE DE QUEM NAVEGA — sessão, cadastro e PREÇO. Lido a cada
 *     requisição com o cliente de cookies; o RLS decide. Preço NUNCA sai das
 *     tabelas — só da view `precos_visiveis`, que devolve zero linhas para
 *     quem não pode ver — e NUNCA entra no cache.
 *
 * As funções usam `cache()` do React: o layout e a página pedem o mesmo menu
 * na mesma requisição e a leitura acontece uma vez só.
 */

/** Visitante sem cookie de login: não há sessão nem preço a consultar. */
async function visitanteSemLogin() {
  return !temCookieDeSessao((await cookies()).getAll());
}

export const POR_PAGINA = 24;

// ---------------------------------------------------------------- estrutura

export type CategoriaMenu = {
  id: number;
  nome: string;
  slug: string;
  descricao: string | null;
  imagem_path: string | null;
  subcategorias: {
    id: number;
    nome: string;
    slug: string;
    descricao: string | null;
  }[];
};

/** Categorias ativas com as subcategorias, na ordem definida no painel. */
export const arvoreCategorias = cache(
  emCache("arvoreCategorias", lerArvoreCategorias, [] as CategoriaMenu[]),
);

async function lerArvoreCategorias(): Promise<CategoriaMenu[]> {
  const data = semErro(
    await criarClientePublico()
      .from("categorias")
      .select(
        "id, nome, slug, descricao, imagem_path, subcategorias(id, nome, slug, descricao, ativo, ordem)",
      )
      .eq("ativo", true)
      .order("ordem")
      .order("nome"),
  );

  return (data ?? []).map((c) => ({
    id: c.id,
    nome: c.nome,
    slug: c.slug,
    descricao: c.descricao,
    imagem_path: c.imagem_path,
    subcategorias: (c.subcategorias ?? [])
      .filter((s) => s.ativo)
      .sort((a, b) => a.ordem - b.ordem || a.nome.localeCompare(b.nome, "pt"))
      .map(({ id, nome, slug, descricao }) => ({ id, nome, slug, descricao })),
  }));
}

export type MarcaComContagem = {
  id: number;
  nome: string;
  slug: string;
  descricao: string | null;
  produtos: number;
};

/** Marcas ativas com a contagem de produtos ativos (a partir de uma coluna
 *  concedida — agregado direto em `produtos` é barrado pela trava de preço).
 *  Era a consulta mais cara por página: traz um id por produto do catálogo. */
export const marcasComContagem = cache(
  emCache("marcasComContagem", lerMarcasComContagem, [] as MarcaComContagem[]),
);

async function lerMarcasComContagem(): Promise<MarcaComContagem[]> {
  const supabase = criarClientePublico();
  const [respFabricantes, respUsos] = await Promise.all([
    supabase
      .from("fabricantes")
      .select("id, nome, slug, descricao")
      .eq("ativo", true)
      .order("nome"),
    supabase.from("produtos").select("fabricante_id").eq("ativo", true),
  ]);
  const fabricantes = semErro(respFabricantes);
  const usos = semErro(respUsos);

  const contagem = new Map<number, number>();
  for (const u of usos ?? []) {
    if (u.fabricante_id == null) continue;
    contagem.set(u.fabricante_id, (contagem.get(u.fabricante_id) ?? 0) + 1);
  }

  return (fabricantes ?? [])
    .map((f) => ({ ...f, produtos: contagem.get(f.id) ?? 0 }))
    .filter((f) => f.produtos > 0)
    .sort((a, b) => b.produtos - a.produtos || a.nome.localeCompare(b.nome, "pt"));
}

/** Total de produtos ativos — número real exibido no hero.
 *  Contagem por coluna concedida (agregado direto é barrado pela trava). */
export const contarProdutosAtivos = cache(
  emCache(
    "contarProdutosAtivos",
    async () => {
      const resp = await criarClientePublico()
        .from("produtos")
        .select("id", { count: "exact", head: true })
        .eq("ativo", true);
      semErro(resp);
      return resp.count ?? 0;
    },
    0,
  ),
);

// ------------------------------------------------------------- configurações

export type ConfigPublica = {
  pedidoMinimo: number;
  aviso: string;
  exibirVarejo: boolean;
};

/**
 * As três chaves públicas de `configuracoes`, com valores padrão seguros.
 * O visitante anônimo enxerga exatamente essas três (política "config
 * publica") — as mesmas que o lojista. Também é lida no fechamento do pedido
 * e no cadastro; o painel apaga o cache ao salvar Configurações, então o
 * pedido mínimo novo vale na hora.
 */
export const configPublica = cache(
  emCache(
    "configPublica",
    async (): Promise<ConfigPublica> => {
      const data = semErro(
        await criarClientePublico()
          .from("configuracoes")
          .select("chave, valor")
          .in("chave", ["pedido_minimo_valor", "catalogo_aviso", "exibir_preco_varejo"]),
      );
      const mapa = new Map((data ?? []).map((c) => [c.chave, c.valor]));
      return {
        pedidoMinimo: Number(mapa.get("pedido_minimo_valor") ?? 0) || 0,
        aviso: String(mapa.get("catalogo_aviso") ?? "").trim(),
        exibirVarejo: mapa.get("exibir_preco_varejo") !== false,
      };
    },
    { pedidoMinimo: 0, aviso: "", exibirVarejo: true },
  ),
);

// -------------------------------------------------------------------- sessão

/**
 * Quem está navegando: visitante, cliente aguardando liberação ou cliente
 * ativo. O RLS só devolve o próprio cadastro, então a consulta é barata.
 */
export const sessaoCatalogo = cache(async () => {
  if (await visitanteSemLogin()) return { user: null, cliente: null };
  const supabase = await criarClienteServidor();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { user: null, cliente: null };

  const { data: cliente } = await supabase
    .from("clientes")
    .select("id, nome, nome_fantasia, status, pode_ver_precos")
    .eq("user_id", user.id)
    .maybeSingle();

  return { user, cliente };
});

// ------------------------------------------------------------------ listagem

export type FiltrosListagem = {
  busca?: string;
  categoriaId?: number;
  subcategoriaId?: number;
  fabricanteId?: number;
  lancamentos?: boolean;
  ordem?: "destaques" | "recentes" | "nome";
  pagina?: number;
  porPagina?: number;
};

export type ProdutoResumo = {
  id: number;
  titulo: string;
  modelo: string;
  slug: string;
  lancamento: boolean;
  categorias: { nome: string; slug: string } | null;
  subcategorias: { nome: string; slug: string } | null;
  fabricantes: { nome: string; slug: string } | null;
  kits: { pecas: number } | null;
  produto_imagens: { storage_path: string; alt: string | null; principal: boolean }[];
};

export type ListagemProdutos = {
  produtos: ProdutoResumo[];
  total: number;
  pagina: number;
  paginas: number;
};

/**
 * Listagem pública com filtros. Nunca toca em coluna de preço. Em cache por
 * combinação de filtros (a chave é o próprio objeto `filtros`, serializado) —
 * a mesma página de categoria, ordem e número serve a todos os visitantes.
 */
export function listarProdutos(filtros: FiltrosListagem): Promise<ListagemProdutos> {
  // Normaliza para que `{pagina: 1}` e `{}` caiam na mesma entrada do cache.
  const chave: FiltrosListagem = {
    busca: filtros.busca?.trim() || undefined,
    categoriaId: filtros.categoriaId || undefined,
    subcategoriaId: filtros.subcategoriaId || undefined,
    fabricanteId: filtros.fabricanteId || undefined,
    lancamentos: filtros.lancamentos || undefined,
    ordem: filtros.ordem ?? "destaques",
    pagina: Math.max(1, filtros.pagina ?? 1),
    porPagina: filtros.porPagina ?? POR_PAGINA,
  };
  return listarProdutosEmCache(JSON.parse(JSON.stringify(chave)));
}

const listarProdutosEmCache = emCache(
  "listarProdutos",
  lerProdutos,
  { produtos: [], total: 0, pagina: 1, paginas: 1 } as ListagemProdutos,
);

async function lerProdutos(filtros: FiltrosListagem): Promise<ListagemProdutos> {
  const supabase = criarClientePublico();
  const porPagina = filtros.porPagina ?? POR_PAGINA;
  const pagina = Math.max(1, filtros.pagina ?? 1);
  const de = (pagina - 1) * porPagina;

  let consulta = supabase
    .from("produtos")
    .select(
      `id, titulo, modelo, slug, lancamento,
       categorias(nome, slug), subcategorias(nome, slug),
       fabricantes(nome, slug), kits(pecas),
       produto_imagens(storage_path, alt, principal)`,
      { count: "exact" },
    )
    .eq("ativo", true);

  // Nome, referência, descrição, tags, marca e categoria — sem acento e
  // aceitando pedaço de palavra. Ver src/lib/busca.ts.
  for (const grupo of await gruposDaBusca(supabase, filtros.busca)) {
    consulta = consulta.or(grupo);
  }
  if (filtros.categoriaId) consulta = consulta.eq("categoria_id", filtros.categoriaId);
  if (filtros.subcategoriaId)
    consulta = consulta.eq("subcategoria_id", filtros.subcategoriaId);
  if (filtros.fabricanteId)
    consulta = consulta.eq("fabricante_id", filtros.fabricanteId);
  if (filtros.lancamentos) consulta = consulta.eq("lancamento", true);

  if (filtros.ordem === "recentes") {
    consulta = consulta.order("created_at", { ascending: false }).order("titulo");
  } else if (filtros.ordem === "nome") {
    // A–Z pela MARCA (pedido do cliente, nov/2026): muitos produtos têm o
    // mesmo nome ("Pijama Infantil"), então o nome sozinho não organiza nada.
    // Dentro da marca, nome e referência.
    consulta = consulta
      .order("fabricantes(nome)", { nullsFirst: false })
      .order("titulo")
      .order("modelo");
  } else {
    // Padrão: lançamentos abrem a vitrine e o resto segue MARCA, nome e
    // referência. Antes era só lançamento + nome — e numa subcategoria como
    // "Sutiãs Adulto", em que quase tudo se chama "Sutiã Adulto", o banco
    // devolvia os empates em qualquer ordem (relatório do cliente de 24/11:
    // "ordem aparentemente aleatória").
    consulta = consulta
      .order("lancamento", { ascending: false })
      .order("fabricantes(nome)", { nullsFirst: false })
      .order("titulo")
      .order("modelo");
  }

  // Desempate final em todas as ordens: sem ele, produtos empatados podem
  // trocar de lugar entre uma página e outra (aparecer duas vezes ou sumir).
  const resp = await consulta.order("id").range(de, de + porPagina - 1);
  const data = semErro(resp);
  const count = resp.count;
  const produtos = (data ?? []) as ProdutoResumo[];

  return {
    produtos,
    total: count ?? 0,
    pagina,
    paginas: Math.max(1, Math.ceil((count ?? 0) / porPagina)),
  };
}

// --------------------------------------------------------------------- preço

export type FaixaPreco = {
  kitMin: number;
  kitMax: number;
  unitarioMin: number;
  unitarioMax: number;
  varejoMin: number;
  varejoMax: number;
};

/**
 * Faixa de preço por produto, para os cartões da vitrine.
 * Devolve um Map VAZIO para visitante sem login — é a view quem decide.
 */
export async function precosPorProduto(ids: number[]) {
  const faixas = new Map<number, FaixaPreco>();
  if (!ids.length) return faixas;
  // Sem login a view devolveria zero linhas de qualquer jeito.
  if (await visitanteSemLogin()) return faixas;

  const supabase = await criarClienteServidor();
  const { data } = await supabase
    .from("precos_visiveis")
    .select(
      "produto_id, preco_kit_atacado, preco_unitario_atacado, preco_kit_varejo",
    )
    .in("produto_id", ids);

  for (const l of data ?? []) {
    if (l.produto_id == null) continue;
    const kit = Number(l.preco_kit_atacado ?? 0);
    const unit = Number(l.preco_unitario_atacado ?? 0);
    const varejo = Number(l.preco_kit_varejo ?? 0);
    const atual = faixas.get(l.produto_id);
    if (!atual) {
      faixas.set(l.produto_id, {
        kitMin: kit,
        kitMax: kit,
        unitarioMin: unit,
        unitarioMax: unit,
        varejoMin: varejo,
        varejoMax: varejo,
      });
    } else {
      atual.kitMin = Math.min(atual.kitMin, kit);
      atual.kitMax = Math.max(atual.kitMax, kit);
      atual.unitarioMin = Math.min(atual.unitarioMin, unit);
      atual.unitarioMax = Math.max(atual.unitarioMax, unit);
      atual.varejoMin = Math.min(atual.varejoMin, varejo);
      atual.varejoMax = Math.max(atual.varejoMax, varejo);
    }
  }
  return faixas;
}

// ------------------------------------------------------------------- produto

/** Ficha completa de um produto ativo, pelo slug. Slug inexistente também
 *  fica em cache (como null) — produto novo apaga o cache ao ser salvo. */
export const produtoPorSlug = cache((slug: string) => produtoPorSlugEmCache(slug));

const produtoPorSlugEmCache = emCache("produtoPorSlug", lerProdutoPorSlug, null);

async function lerProdutoPorSlug(slug: string) {
  const data = semErro(
    await criarClientePublico()
      .from("produtos")
      .select(
        `id, titulo, modelo, slug, descricao, tags, lancamento, updated_at,
         categoria_id, subcategoria_id, fabricante_id,
         categorias(id, nome, slug), subcategorias(id, nome, slug),
         fabricantes(id, nome, slug), kits(pecas, descricao),
         produto_imagens(id, storage_path, alt, ordem, principal),
         produto_tamanhos(id, ativo, ordem, tamanhos(id, valor, tipo, ordem))`,
      )
      .eq("slug", slug)
      .eq("ativo", true)
      .maybeSingle(),
  );

  if (!data) return null;

  return {
    ...data,
    produto_imagens: [...(data.produto_imagens ?? [])].sort(
      (a, b) => Number(b.principal) - Number(a.principal) || a.ordem - b.ordem,
    ),
    produto_tamanhos: (data.produto_tamanhos ?? [])
      .filter((t) => t.ativo && t.tamanhos)
      .sort(
        (a, b) =>
          a.ordem - b.ordem || (a.tamanhos?.ordem ?? 0) - (b.tamanhos?.ordem ?? 0),
      ),
  };
}

/** Preços de um produto por tamanho (vazio para quem não pode ver). */
export async function precosDoProduto(produtoId: number) {
  if (await visitanteSemLogin()) return [];
  const supabase = await criarClienteServidor();
  const { data } = await supabase
    .from("precos_visiveis")
    .select(
      `produto_tamanho_id, tamanho, pecas_no_kit,
       preco_kit_atacado, preco_kit_varejo,
       preco_unitario_atacado, preco_unitario_varejo`,
    )
    .eq("produto_id", produtoId);
  return data ?? [];
}

/** Produtos da mesma subcategoria (ou categoria), excluindo o atual. */
export async function produtosRelacionados(produto: {
  id: number;
  categoria_id: number;
  subcategoria_id: number | null;
}) {
  const filtros: FiltrosListagem = { porPagina: 8, ordem: "destaques" };
  if (produto.subcategoria_id) filtros.subcategoriaId = produto.subcategoria_id;
  else filtros.categoriaId = produto.categoria_id;

  const { produtos } = await listarProdutos(filtros);
  const outros = produtos.filter((p) => p.id !== produto.id).slice(0, 4);

  // Subcategoria pequena demais? Completa com produtos da categoria.
  if (outros.length < 4 && produto.subcategoria_id) {
    const { produtos: daCategoria } = await listarProdutos({
      categoriaId: produto.categoria_id,
      porPagina: 12,
      ordem: "destaques",
    });
    for (const p of daCategoria) {
      if (p.id !== produto.id && !outros.some((o) => o.id === p.id)) {
        outros.push(p);
        if (outros.length === 4) break;
      }
    }
  }
  return outros;
}

// ----------------------------------------------------- resolução de caminhos

export const categoriaPorSlug = cache(async (slug: string) => {
  const arvore = await arvoreCategorias();
  return arvore.find((c) => c.slug === slug) ?? null;
});

/** Redirecionamentos do site antigo: resolve `legado_id` → slug novo. */
export async function slugsPorLegado(tipo: "categoria" | "subcategoria" | "produto", legadoId: number) {
  const supabase = await criarClienteServidor();
  if (tipo === "produto") {
    const { data } = await supabase
      .from("produtos")
      .select("slug")
      .eq("legado_id", legadoId)
      .maybeSingle();
    return data?.slug ?? null;
  }
  if (tipo === "categoria") {
    const { data } = await supabase
      .from("categorias")
      .select("slug")
      .eq("legado_id", legadoId)
      .maybeSingle();
    return data?.slug ?? null;
  }
  const { data } = await supabase
    .from("subcategorias")
    .select("slug, categorias(slug)")
    .eq("legado_id", legadoId)
    .maybeSingle();
  return data ? `${data.categorias?.slug}/${data.slug}` : null;
}

/** Uma foto de vitrine por categoria, para os cartões da home. */
export const fotoDaCategoria = cache((categoriaId: number) =>
  fotoDaCategoriaEmCache(categoriaId),
);

const fotoDaCategoriaEmCache = emCache(
  "fotoDaCategoria",
  async (categoriaId: number): Promise<string | null> => {
    const data = semErro(
      await criarClientePublico()
        .from("produtos")
        .select("produto_imagens!inner(storage_path)")
        .eq("categoria_id", categoriaId)
        .eq("ativo", true)
        .order("lancamento", { ascending: false })
        .limit(1)
        .maybeSingle(),
    );
    return data?.produto_imagens?.[0]?.storage_path ?? null;
  },
  null,
);
