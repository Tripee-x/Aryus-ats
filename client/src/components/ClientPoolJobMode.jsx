import { BriefcaseBusiness, CheckCircle2, Users } from 'lucide-react';

export default function ClientPoolJobMode({ active, onSelect }) {
    return <section className="mb-6" aria-label="Choose job creation type">
        <div className="grid sm:grid-cols-2 gap-3">
            <button type="button" aria-pressed={!active} onClick={() => onSelect(false)} className={`text-left rounded-2xl border p-4 flex gap-3 transition-colors ${!active ? 'border-indigo-400 bg-indigo-50' : 'border-slate-200 bg-white hover:bg-slate-50'}`}>
                <BriefcaseBusiness className="text-slate-500 shrink-0" size={22} /><div><strong className="block text-sm text-slate-800">Create a standard job</strong><span className="text-xs text-slate-500">Choose a company and configure your hiring process.</span></div>
            </button>
            <button type="button" aria-pressed={active} onClick={() => onSelect(true)} className={`text-left rounded-2xl border p-4 flex gap-3 transition-colors ${active ? 'border-violet-400 bg-violet-50 ring-2 ring-violet-100' : 'border-slate-200 bg-white hover:bg-violet-50'}`}>
                <Users className="text-violet-600 shrink-0" size={22} /><div><strong className="block text-sm text-slate-800">Create job from the client pool</strong><span className="text-xs text-slate-500">Find matches in your existing parsed resume pool after saving.</span></div>{active && <CheckCircle2 className="text-violet-600 shrink-0 ml-auto" size={18} />}
            </button>
        </div>
        {active && <div className="mt-3 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 text-white px-5 py-4 flex flex-col sm:flex-row gap-3 sm:items-center sm:justify-between">
            <div><p className="text-sm font-bold">Hiring from the client pool</p><p className="text-xs text-indigo-100 mt-1">Start with the role. Get resume matches with clear skill, experience, and city checks.</p></div>
            <span className="text-xs font-semibold bg-white/15 rounded-lg px-3 py-2 whitespace-nowrap">Create job → Review matches</span>
        </div>}
    </section>;
}
