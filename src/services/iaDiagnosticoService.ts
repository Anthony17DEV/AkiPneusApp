import { api } from './apiService';

export interface MotivoCatalogoIA {
	id: string | number;
	nome: string;
	regiao?: string;
	categoria?: string;
}

export interface DadosPneuParaIA {
	referencia_nome?: string;
	marca?: string;
	modelo?: string;
	tipo?: string;
	grau?: string | number;
	banda_nome?: string;
	dot?: string;
	mm_original?: string | number;
	milimetros?: string | number;
	observacao?: string;
}

export interface DiagnosticoIAParams {
	fotos: string[];
	dadosPneu: DadosPneuParaIA;
	tabelaDanos?: MotivoCatalogoIA[];
}

export type StatusDiagnosticoIA =
	| 'sucesso'
	| 'sem_fotos'
	| 'nao_configurada'
	| 'offline'
	| 'erro';

export interface DiagnosticoIAResult {
	status: StatusDiagnosticoIA;
	motivo_sugerido: string;
	regiao_sugerida?: string;
	categoria_sugerida?: string;
	confianca?: number; // 0 a 100
	resumo_tecnico: string;
	mensagem_status?: string;
}

export const IA_DIAGNOSTICO_CONFIG = {
	habilitada: true,
	endpoint: 'api_ia_diagnostico.php',
	timeoutMs: 15000,
};

function normalizarTexto(str: string): string {
	return String(str || '')
		.normalize('NFD')
		.replace(/[\u0300-\u036f]/g, '')
		.trim()
		.toUpperCase();
}

function casarMotivoNaTabela(motivoIA: string, tabelaDanos: MotivoCatalogoIA[]): MotivoCatalogoIA | null {
	const alvo = normalizarTexto(motivoIA);
	if (!alvo || !Array.isArray(tabelaDanos) || tabelaDanos.length === 0) return null;

	const exato = tabelaDanos.find((item) => normalizarTexto(item.nome) === alvo);
	if (exato) return exato;

	const parcial = tabelaDanos.find((item) => {
		const nomeItem = normalizarTexto(item.nome);
		return nomeItem.includes(alvo) || alvo.includes(nomeItem);
	});
	return parcial || null;
}

async function carregarTabelaDanosParaIA(): Promise<MotivoCatalogoIA[]> {
	try {
		const res = await api.post(
			'api_busca_dinamica.php',
			{ tipo: 'motivo_laudo', busca: '' },
			{ timeout: 6000 }
		);
		if (res?.data?.success && Array.isArray(res.data.data)) {
			return res.data.data.map((item: any) => ({
				id: item.id,
				nome: String(item.nome || '').trim(),
				regiao: item.regiao ? String(item.regiao) : undefined,
				categoria: item.categoria ? String(item.categoria) : undefined,
			}));
		}
		return [];
	} catch {
		return [];
	}
}

export async function analisarDanoPneuIA(params: DiagnosticoIAParams): Promise<DiagnosticoIAResult> {
	const fotosValidas = Array.isArray(params.fotos)
		? params.fotos.filter((f) => typeof f === 'string' && f.trim() !== '')
		: [];

	if (fotosValidas.length === 0) {
		return {
			status: 'sem_fotos',
			motivo_sugerido: '',
			resumo_tecnico: 'Nenhuma foto foi anexada para análise visual.',
			mensagem_status: 'Anexe ao menos uma foto do dano na tela anterior para análise automática ou selecione o motivo manualmente abaixo.',
		};
	}

	if (!IA_DIAGNOSTICO_CONFIG.habilitada) {
		return {
			status: 'nao_configurada',
			motivo_sugerido: '',
			resumo_tecnico: 'Módulo de análise por IA preparado e aguardando ativação da chave.',
			mensagem_status: 'As fotos foram carregadas. Confirme ou selecione o dano/motivo manualmente abaixo para finalizar.',
		};
	}

	try {
		const tabelaDanos =
			params.tabelaDanos && params.tabelaDanos.length > 0
				? params.tabelaDanos
				: await carregarTabelaDanosParaIA();

		const response = await api.post(
			IA_DIAGNOSTICO_CONFIG.endpoint,
			{
				fotos: fotosValidas,
				dados_pneu: params.dadosPneu,
				tabela_danos: tabelaDanos,
			},
			{ timeout: IA_DIAGNOSTICO_CONFIG.timeoutMs }
		);

		const res = response?.data;

		if (!res || !res.success) {
			return {
				status: 'erro',
				motivo_sugerido: '',
				resumo_tecnico: 'Não foi possível concluir o diagnóstico automático neste momento.',
				mensagem_status: res?.message || 'Selecione o motivo manualmente abaixo para continuar.',
			};
		}

		const motivoBruto = String(res.motivo_sugerido || res.motivo || '').trim();
		const matchTabela = casarMotivoNaTabela(motivoBruto, tabelaDanos);

		return {
			status: 'sucesso',
			motivo_sugerido: matchTabela ? matchTabela.nome : motivoBruto,
			regiao_sugerida: matchTabela?.regiao || res.regiao_sugerida || res.regiao || '',
			categoria_sugerida: matchTabela?.categoria || res.categoria_sugerida || res.categoria || '',
			confianca: typeof res.confianca === 'number' ? Math.round(res.confianca) : undefined,
			resumo_tecnico: String(
				res.resumo_tecnico ||
				res.diagnostico ||
				'Análise concluída com base nas imagens enviadas e na tabela de danos.'
			),
		};
	} catch (error: any) {
		const isSemConexao =
			!error?.response ||
			error?.code === 'ECONNABORTED' ||
			error?.code === 'ERR_NETWORK' ||
			String(error?.message || '').toLowerCase().includes('network');

		if (isSemConexao) {
			return {
				status: 'offline',
				motivo_sugerido: '',
				resumo_tecnico: 'Sem conexão com a internet para executar a IA.',
				mensagem_status: 'Modo offline ativo: selecione o dano/motivo manualmente abaixo para continuar normalmente.',
			};
		}

		return {
			status: 'erro',
			motivo_sugerido: '',
			resumo_tecnico: 'A análise por IA ficou temporariamente indisponível.',
			mensagem_status: 'Selecione o dano/motivo manualmente abaixo para finalizar o registro.',
		};
	}
}