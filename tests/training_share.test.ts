import { describe, it, expect } from 'vitest';
import {
  extractTrainingIdFromPath,
  getTrainingShareUrl,
} from '../src/utils/trainingShare';

describe('Compartilhamento e Deep-Link de Cursos (/treinamentos/:id)', () => {
  it('deve gerar a URL completa do curso compartilhado corretamente', () => {
    expect(getTrainingShareUrl('primeiros-passos', 'https://lumi.renovada.app.br')).toBe(
      'https://lumi.renovada.app.br/treinamentos/primeiros-passos'
    );
    expect(getTrainingShareUrl('curso com espaço', 'https://lumi.renovada.app.br/')).toBe(
      'https://lumi.renovada.app.br/treinamentos/curso%20com%20espa%C3%A7o'
    );
    expect(getTrainingShareUrl('', 'https://lumi.renovada.app.br')).toBe(
      'https://lumi.renovada.app.br/treinamentos'
    );
  });

  it('deve extrair e decodificar corretamente o ID do curso a partir do pathname', () => {
    expect(extractTrainingIdFromPath('/treinamentos/primeiros-passos')).toBe('primeiros-passos');
    expect(extractTrainingIdFromPath('/treinamentos/primeiros-passos/')).toBe('primeiros-passos');
    expect(extractTrainingIdFromPath('/treinamentos/curso%20com%20espa%C3%A7o')).toBe(
      'curso com espaço'
    );
    expect(extractTrainingIdFromPath('/treinamentos/')).toBeNull();
    expect(extractTrainingIdFromPath('/biblioteca')).toBeNull();
  });
});
