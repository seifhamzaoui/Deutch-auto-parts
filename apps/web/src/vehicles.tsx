import { Trash2 } from 'lucide-react';
import { useData } from './lib';

/** Modèles proposés à la saisie ; toute autre voiture peut être écrite librement. */
const MODELS: Record<string, string> = {
  Mercedes: 'Classe A W176,Classe A W177,Classe B W246,Classe C W203,Classe C W204,Classe C W205,Classe E W211,Classe E W212,Classe E W213,Classe S W221,Classe S W222,CLA C117,GLA X156,GLC X253,GLK X204,ML W164,ML W166,Sprinter 906,Sprinter 907,Vito W639,Vito W447',
  Volkswagen: 'Golf 4,Golf 5,Golf 6,Golf 7,Golf 8,Polo 9N,Polo 6R,Polo AW,Passat B6,Passat B7,Passat B8,Jetta,Tiguan,Touareg,Touran,Caddy,Transporter T5,Transporter T6,Amarok,Crafter',
  Audi: 'A1,A3 8P,A3 8V,A4 B7,A4 B8,A4 B9,A5,A6 C6,A6 C7,A7,A8,Q2,Q3,Q5,Q7',
  Skoda: 'Fabia,Octavia 2,Octavia 3,Rapid,Superb,Kodiaq,Karoq',
  Seat: 'Ibiza 6J,Ibiza KJ,Leon 1P,Leon 5F,Toledo,Altea,Ateca,Arona',
  Porsche: 'Cayenne,Macan,Panamera,911,Boxster,Cayman',
};
const KNOWN = Object.entries(MODELS).flatMap(([brand, list]) => list.split(',').map((m) => `${brand} ${m}`));

/** Pendant la saisie : une voiture par ligne. Dans la base : séparées par des virgules. */
export const toLines = (s: string) => s.split(/\s*[,;\n]\s*/).filter(Boolean).join('\n');
export const fromLines = (s: string) => [...new Set(s.split(/[,;\n]/).map((v) => v.trim()).filter(Boolean))].join(', ');

export function VehicleList({ value }: { value: string }) {
  const items = fromLines(value).split(', ').filter(Boolean);
  return items.length ? <ul className="min-w-32">{items.map((v) => <li key={v}>{v}</li>)}</ul> : null;
}

/** À placer une fois par page : propositions communes à tous les champs voiture. */
export function VehicleOptions() {
  const { data } = useData<string[]>('/products/vehicles');
  return <datalist id="vehicles">{[...new Set([...(data ?? []), ...KNOWN])].map((v) => <option key={v} value={v} />)}</datalist>;
}

export function VehicleInput({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  const items = value.split('\n');
  return (
    <div className="space-y-1">
      {items.map((v, i) => (
        <div key={i} className="flex gap-1">
          <input aria-label={i ? `${label} (${i + 1})` : label} className="input-sm" list="vehicles" placeholder="Choisir ou écrire" value={v}
            onChange={(e) => onChange(items.map((x, k) => (k === i ? e.target.value : x)).join('\n'))} />
          {items.length > 1 && <button type="button" aria-label={`Retirer ${v || 'la voiture'}`} className="text-slate-500 hover:text-red-700"
            onClick={() => onChange(items.filter((_, k) => k !== i).join('\n'))}><Trash2 size={16} /></button>}
        </div>
      ))}
      <button type="button" className="link text-sm" onClick={() => onChange(`${value}\n`)}>+ Ajouter une voiture</button>
    </div>
  );
}
