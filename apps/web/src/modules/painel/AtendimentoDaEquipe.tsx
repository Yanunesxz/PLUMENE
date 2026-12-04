import { useEffect, useState } from 'react';
import { PackageCheck } from 'lucide-react';
import type { ApiResponse, AtendimentoDoRep } from '@csb/shared';
import { useAuthStore } from '../../store/authStore.js';
import { api } from '../../services/api.js';
import { Skeleton } from '../../components/interface/Skeleton.js';
import { cn, formatBRL } from '../../lib/utils.js';

interface AtendimentoDoMes {
  competencia: string;
  reps: AtendimentoDoRep[];
  sem_foto: number;
}

const pct = (n: number | null): string =>
  n == null ? '—' : `${n.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`;

const corDoPct = (n: number | null): string =>
  n == null ? 'text-muted-foreground' : n >= 95 ? 'text-positive' : n >= 80 ? 'text-warn-soft-foreground' : 'text-danger';

/**
 * PEDIDO VENDIDO × ATENDIDO POR REPRESENTANTE (059, Yan 03/12/2026).
 *
 * O mês é o do pedido que CHEGOU. Entra no % só o pedido que voltou FATURADO
 * do Control; o que ainda espera aparece contado ao lado, sem puxar o % para
 * baixo. Quem atendeu pior vem primeiro — a conta é da API
 * (`somarAtendimentoPorRep`, shared).
 */
export function AtendimentoDaEquipe({ competencia }: { competencia: string }) {
  const { token } = useAuthStore();
  const [dados, setDados] = useState<AtendimentoDoMes | null>(null);
  const [erro, setErro] = useState<string | null>(null);

  useEffect(() => {
    if (!token) return;
    let vivo = true;
    setDados(null);
    setErro(null);
    api
      .get<ApiResponse<AtendimentoDoMes>>(`/reps/atendimento?competencia=${competencia}`, token)
      .then((r) => vivo && setDados(r.data))
      .catch((e: unknown) => vivo && setErro(e instanceof Error ? e.message : 'Não deu para ler o atendimento.'));
    return () => {
      vivo = false;
    };
  }, [token, competencia]);

  const total = dados?.reps.reduce(
    (s, r) => ({ vendido: s.vendido + r.vendido.pecas, atendido: s.atendido + r.atendido.pecas }),
    { vendido: 0, atendido: 0 },
  );
  const pctTotal = total && total.vendido > 0 ? Math.round((total.atendido / total.vendido) * 1000) / 10 : null;

  return (
    <section className="rounded-xl border border-border bg-card shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
          <PackageCheck className="h-4 w-4 text-muted-foreground" strokeWidth={2} />
          Pedido vendido × atendido
        </h2>
        {pctTotal != null && (
          <span className="text-sm text-muted-foreground">
            Equipe: <span className={cn('tnum font-bold', corDoPct(pctTotal))}>{pct(pctTotal)}</span> das peças
          </span>
        )}
      </div>

      {erro ? (
        <p className="px-4 py-3 text-sm text-danger">{erro}</p>
      ) : !dados ? (
        <div className="space-y-2 p-4">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-8 w-full" />
          ))}
        </div>
      ) : dados.reps.length === 0 ? (
        <p className="px-4 py-6 text-center text-sm text-muted-foreground">Nenhum pedido chegou neste mês.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[560px] text-sm">
            <thead>
              <tr className="border-b border-border text-left text-xs uppercase tracking-wide text-muted-foreground">
                <th className="px-4 py-2 font-medium">Representante</th>
                <th className="px-2 py-2 text-right font-medium">Vendido</th>
                <th className="px-2 py-2 text-right font-medium">Atendido</th>
                <th className="px-2 py-2 text-right font-medium">% peças</th>
                <th className="px-2 py-2 text-right font-medium">% valor</th>
                <th className="px-4 py-2 text-right font-medium">Aguardando</th>
              </tr>
            </thead>
            <tbody>
              {dados.reps.map((r) => (
                <tr key={r.rep_id} className="border-b border-border last:border-0">
                  <td className="px-4 py-2 text-foreground">
                    {r.rep_nome ?? 'Representante'}
                    <span className="block text-xs text-muted-foreground">
                      {r.pedidos} {r.pedidos === 1 ? 'pedido' : 'pedidos'}
                      {r.cancelados > 0 && ` · ${r.cancelados} cancelado${r.cancelados === 1 ? '' : 's'}`}
                    </span>
                  </td>
                  <td className="tnum px-2 py-2 text-right text-foreground">
                    {r.vendido.pecas} pç
                    {r.vendido.total != null && (
                      <span className="block text-xs text-muted-foreground">{formatBRL(r.vendido.total)}</span>
                    )}
                  </td>
                  <td className="tnum px-2 py-2 text-right text-foreground">
                    {r.atendido.pecas} pç
                    {r.atendido.total != null && (
                      <span className="block text-xs text-muted-foreground">{formatBRL(r.atendido.total)}</span>
                    )}
                  </td>
                  <td className={cn('tnum px-2 py-2 text-right font-semibold', corDoPct(r.percentual_pecas))}>
                    {pct(r.percentual_pecas)}
                  </td>
                  <td className={cn('tnum px-2 py-2 text-right', corDoPct(r.percentual_valor))}>
                    {pct(r.percentual_valor)}
                  </td>
                  <td className="tnum px-4 py-2 text-right text-muted-foreground">{r.aguardando}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {dados && (
        <p className="border-t border-border px-4 py-2 text-xs text-muted-foreground">
          Entra no % só o pedido que voltou faturado do Control. “Aguardando” ainda não voltou faturado
          (pode nem ter sido lançado).
          {dados.sem_foto > 0 &&
            ` ${dados.sem_foto} pedido${dados.sem_foto === 1 ? '' : 's'} sem a cópia da aprovação usam o pedido como está hoje.`}
        </p>
      )}
    </section>
  );
}
