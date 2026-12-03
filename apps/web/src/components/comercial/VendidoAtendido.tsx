import { PackageCheck } from 'lucide-react';
import { formatBRL } from '../../lib/utils.js';
import { ENTRADA_DO_PEDIDO_LABELS, type AtendimentoDoPedido, type EntradaDoPedido } from '@csb/shared';

interface Props {
  atendimento: AtendimentoDoPedido;
  /** O número do pedido no app — o número do Vendido. */
  numero: number | null;
  entrada?: EntradaDoPedido | undefined;
}

const pct = (n: number | null): string =>
  n == null ? '—' : `${n.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`;

/**
 * PEDIDO VENDIDO × PEDIDO ATENDIDO (059, Yan 03/12/2026).
 *
 * O Vendido é o pedido como a Larissa APROVOU (a foto da aprovação), com o
 * número do app. O Atendido é o que entrou no Control e só fecha quando volta
 * FATURADO — até lá o % aparece "em andamento". Num fracionado, a soma das
 * entregas, com os números de lá. A conta vem pronta da API
 * (`calcularAtendimento`, shared).
 */
export function VendidoAtendido({ atendimento: a, numero, entrada }: Props) {
  const aguardando = a.situacao === 'aguardando';
  const cancelado = a.situacao === 'cancelado';
  // Lançado mas ainda não voltou faturado: pode mudar dentro do Control.
  const emAndamento = a.situacao === 'em_andamento';
  const corDoPct =
    a.percentual_pecas == null
      ? 'text-muted-foreground'
      : a.percentual_pecas >= 95
        ? 'text-positive'
        : a.percentual_pecas >= 80
          ? 'text-warn-soft-foreground'
          : 'text-danger';

  return (
    <div className="rounded-xl border border-border bg-card shadow-sm">
      <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
          <PackageCheck className="h-4 w-4 text-muted-foreground" strokeWidth={2} />
          Pedido vendido × atendido
        </h2>
        {!aguardando && (
          <span className="flex items-baseline gap-2">
            {emAndamento && <span className="text-xs text-muted-foreground">em andamento</span>}
            <span
              className={`tnum text-lg font-bold ${emAndamento ? 'text-muted-foreground' : corDoPct}`}
              title="Atendido ÷ Vendido, em peças"
            >
              {pct(a.percentual_pecas)}
            </span>
          </span>
        )}
      </div>

      <div className="grid grid-cols-2 gap-3 px-4 py-3">
        <div>
          <p className="text-xs uppercase tracking-wide text-muted-foreground">
            Vendido{numero != null ? ` · #${numero}` : ''}
          </p>
          <p className="tnum mt-0.5 text-sm font-semibold text-foreground">{a.vendido.pecas} peças</p>
          {a.vendido.total != null && (
            <p className="tnum text-xs text-muted-foreground">{formatBRL(a.vendido.total)}</p>
          )}
          {entrada && <p className="mt-1 text-xs text-muted-foreground">{ENTRADA_DO_PEDIDO_LABELS[entrada]}</p>}
        </div>
        <div>
          <p className="text-xs uppercase tracking-wide text-muted-foreground">
            Atendido{a.numeros.length > 0 ? ` · ${a.numeros.join(' + ')}` : ''}
          </p>
          {aguardando ? (
            <p className="mt-0.5 text-sm text-muted-foreground">Aguardando lançamento no Control</p>
          ) : cancelado ? (
            <p className="mt-0.5 text-sm text-muted-foreground">Pedido cancelado</p>
          ) : (
            <>
              <p className="tnum mt-0.5 text-sm font-semibold text-foreground">{a.atendido.pecas} peças</p>
              {a.atendido.total != null && (
                <p className="tnum text-xs text-muted-foreground">
                  {formatBRL(a.atendido.total)}
                  {a.percentual_valor != null && ` · ${pct(a.percentual_valor)} do valor`}
                </p>
              )}
            </>
          )}
        </div>
      </div>

      {(emAndamento || a.sem_foto) && (
        <div className="space-y-1 border-t border-border px-4 py-2 text-xs text-muted-foreground">
          {emAndamento && (
            <p>
              {a.entregas > 1
                ? `${a.entregas - a.entregas_pendentes} de ${a.entregas} entregas voltaram faturadas. `
                : ''}
              O Atendido é o que foi lançado e ainda pode mudar no Control: o % fecha quando o pedido voltar
              faturado.
            </p>
          )}
          {a.sem_foto && (
            <p>
              Pedido sem a cópia da aprovação: o Vendido é o pedido como está hoje, e pode já ter ajustes do
              escritório.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
