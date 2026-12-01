import { BarChart3, ShoppingBag, ClipboardList, Users, LayoutDashboard, Contact, Gauge, UploadCloud, KeyRound, Store, ShieldCheck, CalendarClock, BellRing, Cable, Wallet, FileUp } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { temPermissao } from '@csb/shared';
import type { UserRole, PermissaoGerente } from '@csb/shared';

export interface NavItem {
  to: string;
  label: string;
  /** Rótulo curto para o menu inferior do celular (6 itens em tela estreita). */
  short?: string;
  icon: LucideIcon;
  /** Casa exata da rota (evita "ativo" em sub-rotas). */
  end?: boolean;
  /**
   * Fila de decisão que este item abre. Quando há pedido parado nela, o menu
   * mostra o número — é assim que o representante descobre que chegou algo sem
   * precisar abrir a tela para conferir. `alertas` é o número da central de
   * Alertas do rep (urgentes + não vistos).
   */
  fila?: 'triagem' | 'aprovacao' | 'alertas';
  /** Tecla do gerente que abre esta tela. Sem isto, todo gerente vê o item. */
  permissao?: PermissaoGerente;
}

/**
 * A área Cashback (058; Yan, 12/11/2026): o cashback que a venda interna passa
 * aos clientes. O representante comum não vê — `navItemsForRole` só a põe no
 * menu do rep quando ele é de venda interna.
 */
const cashbackItem: NavItem = { to: '/cashback', label: 'Cashback', icon: Wallet };

/**
 * Importar pedido da planilha (01/12/2026; Yan: "uma aba de importação de
 * pedidos da planilha para o aplicativo dos representantes"). Aba do rep —
 * quem recebe o formulário preenchido do lojista. Os outros papéis que montam
 * pedido (o SAC, cujo menu é de três telas e só elas; gerente, admin,
 * financeiro) chegam pelo link do Novo pedido.
 */
const importarPedidoItem: NavItem = { to: '/importar-pedido', label: 'Importar pedido', short: 'Importar', icon: FileUp };

const repItems: NavItem[] = [
  { to: '/minha-area', label: 'Minha área', short: 'Área', icon: Gauge, fila: 'triagem' },
  { to: '/alertas', label: 'Alertas', icon: BellRing, fila: 'alertas' },
  { to: '/catalog', label: 'Catálogo', icon: ShoppingBag },
  { to: '/orders', label: 'Pedidos', icon: ClipboardList },
  importarPedidoItem,
  { to: '/customers', label: 'Clientes', icon: Users },
  { to: '/acessos', label: 'Acessos', icon: KeyRound },
];

// A loja compra e acompanha. Nada de carteira nem aprovação.
const storeItems: NavItem[] = [
  { to: '/minha-area', label: 'Minha área', short: 'Área', icon: Store },
  { to: '/catalog', label: 'Catálogo', icon: ShoppingBag },
  { to: '/orders', label: 'Meus pedidos', short: 'Pedidos', icon: ClipboardList },
];

const managerItems: NavItem[] = [
  // Sem número no Painel: a fila de aceite é do financeiro, não do gerente.
  { to: '/dashboard', label: 'Painel', icon: LayoutDashboard },
  { to: '/catalog', label: 'Catálogo', icon: ShoppingBag },
  { to: '/orders', label: 'Pedidos', icon: ClipboardList },
  { to: '/customers', label: 'Clientes', icon: Users },
  // As tarefas que o escritório marcou e o andamento (OK do rep, feitas).
  { to: '/atividades', label: 'Atividades', short: 'Ativ.', icon: CalendarClock },
  { to: '/representantes', label: 'Representantes', short: 'Reps', icon: Contact, permissao: 'gerenciar_representantes' },
  // Metas e desempenho da equipe num relance (19/10/2026) — logo abaixo de
  // Representantes, pedido do Yan. Sem tecla: o gerente sem a de gerenciar
  // representantes continua vendo as metas (é leitura).
  { to: '/desempenho', label: 'Metas', icon: BarChart3 },
  cashbackItem,
  { to: '/acessos', label: 'Acessos', icon: KeyRound },
  // Importar era exclusiva do admin — que continua vendo sempre, porque tecla
  // não se aplica a ele. O gerente só vê se o admin ligar a dele.
  { to: '/importar', label: 'Importar produtos', short: 'Importar', icon: UploadCloud, permissao: 'importar_produtos' },
  // O estado da integração com o Control (o gerente olha; quem pede é o financeiro/admin).
  { to: '/integracao', label: 'Integração', short: 'Control', icon: Cable },
];

// Controle de logins não tem tecla: é do admin e ponto.
const adminItems: NavItem[] = [
  ...managerItems,
  { to: '/logins', label: 'Logins', icon: ShieldCheck },
];

// O financeiro recebe o que a fábrica aprovou: fatura, ajusta pedido quando
// precisa e confere cadastros. Clientes e representantes são LEITURA (a API
// nega escrita); a área dele traz o botão de atualizar o app.
const financeiroItems: NavItem[] = [
  { to: '/minha-area', label: 'Minha área', short: 'Área', icon: Gauge },
  // O número no menu é a fila "Chegaram": pedidos aguardando o aceite dele.
  { to: '/orders', label: 'Pedidos', icon: ClipboardList, fila: 'aprovacao' },
  { to: '/catalog', label: 'Catálogo', icon: ShoppingBag },
  { to: '/customers', label: 'Clientes', icon: Users },
  cashbackItem,
  { to: '/representantes', label: 'Representantes', short: 'Reps', icon: Contact },
  // É a mesa dele que espera o número do Control: aqui ele vê se o Control
  // está chegando e pede uma passada agora.
  { to: '/integracao', label: 'Integração', short: 'Control', icon: Cable },
];

// O relacionamento (Bruna) seleciona o cliente e encaminha pro rep — e
// acompanha o OK. Duas telas, de propósito: o resto do sistema não é dela.
const relacionamentoItems: NavItem[] = [
  { to: '/atividades', label: 'Atividades', icon: CalendarClock },
  { to: '/customers', label: 'Clientes', icon: Users },
];

/**
 * O SAC (056). Pedido do Yan, 04/11/2026: "no SAC vai poder criar pedido, ver
 * todos os clientes, e vai ver criar cliente". Três telas, e só elas: o
 * catálogo (para montar o pedido), os pedidos DELE e a carteira inteira. Sem
 * "Minha área" (é a do representante: metas, bonificação, triagem de loja),
 * sem Painel, sem Atividades, sem Acessos.
 */
const sacItems: NavItem[] = [
  { to: '/catalog', label: 'Catálogo', icon: ShoppingBag },
  { to: '/orders', label: 'Pedidos', icon: ClipboardList },
  { to: '/customers', label: 'Clientes', icon: Users },
];

/**
 * O VISUALIZADOR (054). Pedido do Yan, 15/10/2026: "ele pode ver tudo so nao
 * pode alterar nada (…) ve cliente, produto ve tudo tudo mas nao altera nada".
 *
 * Tudo o que ele LÊ e nada que leve a tela de escrita: sem "Minha área" (é
 * cheia de ação — push, relatório de IA, OK de tarefa, fila offline), sem
 * "Alertas" (central do representante, que ativa os avisos), sem "Acessos" (é
 * gerar convite e vitrine) e sem "Importar produtos".
 *
 * Nenhum item com `fila:` de propósito: fila é marcador de trabalho a fazer, e
 * ele não trabalha fila nenhuma. Com oito itens, os rótulos curtos são o que
 * faz o menu de abas do celular caber.
 */
const visualizadorItems: NavItem[] = [
  { to: '/dashboard', label: 'Painel', icon: LayoutDashboard },
  { to: '/orders', label: 'Pedidos', icon: ClipboardList },
  { to: '/catalog', label: 'Catálogo', short: 'Catál.', icon: ShoppingBag },
  { to: '/customers', label: 'Clientes', short: 'Client.', icon: Users },
  { to: '/representantes', label: 'Representantes', short: 'Reps', icon: Contact },
  { to: '/desempenho', label: 'Metas', icon: BarChart3 },
  cashbackItem,
  { to: '/atividades', label: 'Atividades', short: 'Ativ.', icon: CalendarClock },
  { to: '/integracao', label: 'Integração', short: 'Control', icon: Cable },
  { to: '/logins', label: 'Logins', icon: ShieldCheck },
];

export function navItemsForRole(
  role: UserRole | undefined,
  permissions?: PermissaoGerente[] | null,
  vendaInterna = false,
): NavItem[] {
  const daFabrica = role === 'admin' ? adminItems : role === 'manager' ? managerItems : null;
  if (daFabrica && role) {
    return daFabrica.filter((i) => !i.permissao || temPermissao(role, permissions ?? null, i.permissao));
  }
  if (role === 'financeiro') return financeiroItems;
  if (role === 'relacionamento') return relacionamentoItems;
  // O SAC (056): três telas — antes do `return repItems` do fim, senão ele
  // herdaria Minha área, Alertas e Acessos do representante.
  if (role === 'sac') return sacItems;
  // Antes do `return repItems` do fim, que é o que o papel desconhecido pega:
  // sem este ramo o visualizador ganharia o menu do REPRESENTANTE inteiro
  // (Minha área com fila de triagem, Alertas e Acessos).
  if (role === 'visualizador') return visualizadorItems;
  if (role === 'store') return storeItems;
  // A venda interna (031) é rep com um interruptor: ganha o Cashback logo
  // depois de Clientes.
  if (vendaInterna) {
    const i = repItems.findIndex((item) => item.to === '/customers') + 1;
    return [...repItems.slice(0, i), cashbackItem, ...repItems.slice(i)];
  }
  return repItems;
}
