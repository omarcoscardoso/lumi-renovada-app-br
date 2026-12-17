import React from 'react';
import { Play, X, ExternalLink, Link as LinkIcon, BookOpen } from 'lucide-react';
import { TrainingLesson } from '../../../../types/training';
import { BookSummary } from '../../../../data/bookTypes';
import { getEmbedVideoUrl } from '../../../../utils/videoEmbed';
import { ReaderTheme } from '../../../Navbar';

export interface LessonPreviewModalProps {
  lesson: TrainingLesson | null;
  onClose: () => void;
  trainingTitle?: string;
  books?: BookSummary[];
  theme?: ReaderTheme;
}

export const LessonPreviewModal: React.FC<LessonPreviewModalProps> = ({
  lesson,
  onClose,
  trainingTitle,
  books = [],
  theme = 'dark',
}) => {
  if (!lesson) return null;
  const isLight = theme === 'light';
  const linkedBook = lesson.complementaryBookId
    ? books.find((b) => b.id === lesson.complementaryBookId) || null
    : null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-in fade-in">
      <div
        className={`relative w-full max-w-4xl rounded-3xl overflow-hidden border shadow-2xl flex flex-col max-h-[90vh] ${
          isLight ? 'bg-white border-slate-200 text-slate-900' : 'bg-[#151934] border-slate-800 text-slate-100'
        }`}
      >
        {/* Modal Header */}
        <div className="p-4 sm:p-5 border-b border-slate-700/50 flex items-center justify-between shrink-0">
          <div className="flex items-center space-x-3">
            <div className="w-9 h-9 rounded-xl bg-blue-500/10 text-blue-400 border border-blue-500/20 flex items-center justify-center">
              <Play className="w-4 h-4 fill-current" />
            </div>
            <div>
              <h3 className="font-bold text-base line-clamp-1">{lesson.title}</h3>
              <div className="text-xs text-slate-400 flex items-center space-x-2 mt-0.5">
                {trainingTitle && <span>{trainingTitle}</span>}
                {trainingTitle && <span>&bull;</span>}
                <span>{lesson.durationMinutes} minutos</span>
                <span>&bull;</span>
                <span className="capitalize">{lesson.videoType === 'youtube' ? 'YouTube' : 'Google Drive'}</span>
              </div>
            </div>
          </div>
          <button
            onClick={onClose}
            className={`p-2 rounded-xl border transition-colors cursor-pointer ${
              isLight
                ? 'bg-slate-100 hover:bg-slate-200 border-slate-200 text-slate-700'
                : 'bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-300'
            }`}
            title="Fechar"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Modal Body with 16:9 Player */}
        <div className="p-4 sm:p-6 space-y-4 overflow-y-auto">
          <div className="relative aspect-video rounded-2xl overflow-hidden bg-black border border-slate-800 shadow-2xl">
            <iframe
              src={getEmbedVideoUrl(lesson.videoUrl, lesson.videoType)}
              title={lesson.title}
              className="w-full h-full border-0"
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
              allowFullScreen
            />
          </div>

          {lesson.description && (
            <div
              className={`p-4 rounded-xl border text-sm ${
                isLight
                  ? 'bg-slate-50 border-slate-200 text-slate-700'
                  : 'bg-slate-900/60 border-slate-800 text-slate-300'
              }`}
            >
              <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400 mb-1">Descrição da Aula:</h4>
              <p>{lesson.description}</p>
            </div>
          )}

          {lesson.complementaryBookId && (
            <div
              className={`p-4 rounded-xl border flex items-center gap-3 ${
                isLight
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-emerald-950/25 border-emerald-500/30 text-emerald-200'
              }`}
            >
              <div className="p-2 rounded-xl bg-emerald-500/15 text-emerald-500 shrink-0">
                <BookOpen className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <h4 className="text-[10px] font-bold uppercase tracking-wider text-emerald-500">
                  Livro Complementar da Biblioteca
                </h4>
                <p className="text-xs font-semibold truncate mt-0.5">
                  {linkedBook ? `${linkedBook.titlePt} — ${linkedBook.author}` : lesson.complementaryBookId}
                </p>
              </div>
            </div>
          )}

          {lesson.referenceLinks && lesson.referenceLinks.length > 0 && (
            <div
              className={`p-4 rounded-xl border space-y-2.5 ${
                isLight
                  ? 'bg-slate-50 border-slate-200 text-slate-700'
                  : 'bg-slate-900/60 border-slate-800 text-slate-300'
              }`}
            >
              <h4 className="text-xs font-bold uppercase tracking-wider text-blue-400 flex items-center gap-1.5">
                <LinkIcon className="w-3.5 h-3.5" />
                <span>Links de Referência & Materiais Externos ({lesson.referenceLinks.length})</span>
              </h4>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {lesson.referenceLinks.map((ref, idx) => (
                  <a
                    key={ref.id || idx}
                    href={ref.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={`p-3 rounded-xl border transition-all flex items-start justify-between gap-2.5 group ${
                      isLight
                        ? 'bg-white border-slate-200 hover:border-blue-400 text-slate-800'
                        : 'bg-[#171B38] border-slate-700/80 hover:border-blue-500/60 text-slate-100'
                    }`}
                  >
                    <div className="min-w-0">
                      <p className="font-semibold text-xs group-hover:text-blue-400 transition-colors truncate">
                        {ref.title}
                      </p>
                      {ref.description && (
                        <p className="text-[11px] text-slate-400 line-clamp-1 mt-0.5">{ref.description}</p>
                      )}
                    </div>
                    <ExternalLink className="w-3.5 h-3.5 text-blue-400 shrink-0 mt-0.5" />
                  </a>
                ))}
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
            <a
              href={lesson.videoUrl}
              target="_blank"
              rel="noreferrer"
              className="text-xs text-blue-400 hover:underline inline-flex items-center space-x-1.5"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span>Abrir link original ({lesson.videoType === 'youtube' ? 'YouTube' : 'Google Drive'})</span>
            </a>
            <button
              onClick={onClose}
              className="px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-medium text-xs shadow transition-colors cursor-pointer"
            >
              Fechar Visualizador
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
