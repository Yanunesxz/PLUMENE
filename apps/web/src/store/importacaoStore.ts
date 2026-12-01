import { create } from 'zustand';
import type { PedidoDaPlanilha } from '../lib/planilha/importacao.js';

/**
 * A planilha lida na tela "Importar pedido", guardada enquanto o app está
 * aberto. Existe para o "Cadastrar com os dados da planilha": a pessoa vai à
 * tela de Clientes, salva o cliente novo e VOLTA para a importação — sem isto
 * teria de escolher o arquivo de novo.
 *
 * Só em memória, de propósito: a planilha é o pedido de um cliente, e deixá-la
 * gravada no aparelho depois que o pedido foi montado não serve a ninguém. O
 * pedido montado mora no carrinho (que já é persistido).
 */
interface ImportacaoState {
  pedido: PedidoDaPlanilha | null;
  /** O cliente escolhido à mão quando a planilha não casou sozinha. */
  clienteEscolhido: string;
  carregar: (pedido: PedidoDaPlanilha) => void;
  escolherCliente: (id: string) => void;
  limpar: () => void;
}

export const useImportacaoStore = create<ImportacaoState>()((set) => ({
  pedido: null,
  clienteEscolhido: '',
  carregar: (pedido) => set({ pedido, clienteEscolhido: '' }),
  escolherCliente: (clienteEscolhido) => set({ clienteEscolhido }),
  limpar: () => set({ pedido: null, clienteEscolhido: '' }),
}));
