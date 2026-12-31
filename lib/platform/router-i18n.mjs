/* French and English entry router (phase 1), next to the Arabic router that stays unchanged. Same contract: route(text) -> { tree, entry, via, score, ambiguousWith }.
   It names a (tree, entry) only; facts, fixes and leaves are never decided here. Entry letters are the ones of the tree markdowns.
   It is a keyword matcher written for this layer: it was NOT measured with the scenario gym, so no accuracy is claimed. */
export const fold = (s) => String(s).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[’']/g, " ").replace(/\s+/g, " ");
const E = (tree, entry, ...any) => ({ tree, entry, res: any.map((p) => new RegExp(p)) });
const NOT = "(?:not|no|won t|can t|cannot|doesn t|does not|isn t|ne .{0,20}pas|pas|plus|impossible)";
export const RULES = [
  E("network", "أ", "no (internet|network|connection)", "(pas|plus) (de |d )?(internet|connexion|reseau)", "internet.{0,20}(down|not working|ne marche|ne fonctionne)", "169\\.254"),
  E("network", "ب", "slow (internet|network|connection|wifi|wi-fi)", "(internet|network|wifi|wi-fi|connexion|reseau).{0,20}(slow|lent|keeps dropping|drops|coupe|instable)"),
  E("network", "ج", "\\bvpn\\b"),
  E("network", "د", "(site|website|page).{0,30}" + NOT + ".{0,15}(open|load|ouvr|charg)", "by name", "par (son |le )?nom", "\\bdns\\b"),
  E("performance", "أ", "(computer|pc|laptop|ordinateur|machine|poste).{0,20}(slow|lent|rame)", "everything is slow", "tout est lent", "disk (is )?at 100", "disque a 100"),
  E("performance", "ج", "(slow|long).{0,15}(boot|start ?up)", "demarrage.{0,15}(lent|long)", "takes forever to (boot|start)"),
  E("performance", "د", "overheat", "(fan|ventilateur).{0,20}(loud|noise|bruit|fort)", "surchauffe", "chauffe"),
  E("performance", "هـ", "freez", "blue screen", "ecran bleu", "\\bfige", "se bloque"),
  E("software", "أ", "(windows )?update.{0,20}(stuck|fail)", "mise a jour.{0,20}(bloque|echoue)"),
  E("software", "ب", "(can t|cannot|won t|unable to|impossible d ) ?.{0,6}install", "install.{0,20}fail", "ne s installe pas"),
  E("software", "ج", "(app|application|software|program|logiciel|programme|excel|word).{0,30}(crash|closes|won t open|not open|ne s ouvre|plante|se ferme)"),
  E("software", "د", "licen[sc]e", "activat", "activation"),
  E("software", "هـ", "(after|since) (the |an )?update", "(depuis|apres) (la |une )?mise a jour"),
  E("printer", "أ", "(print|impression).{0,30}(fail|nothing|stuck|bloque|echoue)", "nothing (comes out|prints)", "(cannot|can t|won t|impossible d ) ?.{0,4}(print|imprimer)", "n imprime (pas|plus|rien)", "rien ne sort", "(printer|imprimante|it) (is |s )?(not|isn t|won t|doesn t|stopped|has stopped) (print|work)", "(printer|imprimante).{0,20}ne (marche|fonctionne) (pas|plus)"),
  E("printer", "ب", "(printer|imprimante).{0,30}(missing|not (showing|found)|disappear|introuvable|n apparait|disparu)"),
  E("printer", "ج", "(print|impression).{0,30}(quality|qualite|faded|pale|lines|traits)", "paper jam", "bourrage"),
  E("printer", "د", "(printer|imprimante).{0,30}(offline|hors ligne)"),
  E("cloud", "أ", "(file|fichier)s?.{0,30}(not upload|won t upload|ne se (televerse|charge))"),
  E("cloud", "ج", "conflict.{0,15}(copy|version)", "(copie|version).{0,15}conflit"),
  E("cloud", "د", "shar(e|ing) link", "lien de partage"),
  E("cloud", "هـ", "(onedrive|sharepoint).{0,30}(sync|synchro|error|erreur)", "sync.{0,20}(stuck|fail|error)", "synchronisation"),
  E("email", "أ", "outlook.{0,30}(crash|freez|won t open|not open|does not open|doesn t open|ne s ouvre|plante|se fige)"),
  E("email", "ب", "(can t|cannot|unable to).{0,8}(send|receive).{0,20}(email|e-mail|mail)", "(email|e-mail|mail|message)s?.{0,30}(bounce|not arriving|not received|ne partent|n arrivent)", "impossible d (envoyer|recevoir).{0,20}(mail|e-mail|message)"),
  E("email", "ج", "outlook search", "search.{0,20}outlook", "recherche.{0,20}outlook"),
  E("email", "د", "(phone|telephone|mobile).{0,30}(email|e-mail|mail|outlook)"),
  E("email", "none", "signature", "calendar", "calendrier", "agenda"),
  E("mobile", "أ", "(phone|telephone).{0,30}(teams|notification)", "notification.{0,20}(phone|telephone)"),
  E("mobile", "ب", "authenticator"),
  E("mobile", "ج", "intune", "company portal", "portail d entreprise"),
  E("av", "أ", "no (sound|audio)", "(pas|plus) de son", "(sound|audio|headset|casque|son).{0,25}(not working|broken|ne marche|ne fonctionne)"),
  E("av", "ب", "\\bmic(rophone)?\\b", "(they|people) can t hear me", "on ne m entend"),
  E("av", "ج", "\\b(web)?cam(era)?\\b"),
  E("av", "د", "(second|external) (screen|monitor)", "(deuxieme|second) ecran", "no signal", "pas de signal"),
  E("boot", "أ", "(computer|pc|laptop|ordinateur).{0,25}(won t|will not|does not|doesn t) (turn on|power on|start|boot)", "(ne s allume|ne demarre) (pas|plus)"),
  E("boot", "ب", "black screen", "ecran noir"),
  E("boot", "هـ", "bitlocker", "recovery key", "cle de recuperation"),
  E("field", "أ", "receipt printer", "imprimante (a |de )?tickets?"),
  E("field", "ب", "cash drawer", "tiroir[- ]caisse"),
  E("field", "د", "barcode", "code[- ]barres?", "scale", "balance"),
  E("security", "أ", "phishing", "hameconnage", "suspicious (email|e-mail|mail|attachment)", "(mail|e-mail|piece jointe) suspect"),
  E("security", "ب", "antivirus", "virus", "malware"),
  E("security", "ج", "ransom", "rancon", "files? (are |is )?encrypted", "fichiers? chiffres"),
  E("security", "هـ", "(lost|stolen) (my )?(laptop|phone|computer)", "(perdu|vole).{0,20}(ordinateur|telephone|portable)", "(ordinateur|telephone|portable).{0,20}(perdu|vole)"),
  E("security", "و", "(scam|fake) (call|support)", "appel (frauduleux|d arnaque)", "arnaque"),
  E("signin", "*", "(can t|cannot|unable to) (sign|log) ?in", "(sign|log) ?in.{0,15}(fail|problem)", "password", "mot de passe", "account (is )?locked", "compte (est )?(bloque|verrouille)", "impossible de (me )?connecter a (mon |ma )?(compte|session)", "\\bmfa\\b"),
  E("rooms", "*", "meeting room", "salle de reunion"),
  E("files", "*", "(lost|deleted|missing) (my )?(file|document)", "(fichier|document)s?.{0,20}(perdu|supprime|disparu)"),
];
const ORDER = [...new Set(RULES.map((r) => r.tree))];
export function routeLatin(text) {
  const t = fold(text);
  const hits = RULES.map((r) => ({ tree: r.tree, entry: r.entry, score: r.res.filter((re) => re.test(t)).length })).filter((h) => h.score > 0);
  if (!hits.length) return { tree: null, entry: "none", via: "none", score: 0, ambiguousWith: [] };
  /* equal scores: the more specific trees (listed rules for printer, email...) win over the generic network/performance/software */
  const generic = new Set(["network", "performance", "software"]);
  hits.sort((a, b) => b.score - a.score || Number(generic.has(a.tree)) - Number(generic.has(b.tree)) || ORDER.indexOf(a.tree) - ORDER.indexOf(b.tree));
  const best = hits[0];
  return { tree: best.tree, entry: best.entry, via: "entry", score: best.score, ambiguousWith: [...new Set(hits.filter((h) => h.score === best.score && h.tree !== best.tree).map((h) => h.tree))] };
}
/* Arabic script anywhere -> the injected Arabic router first; otherwise the latin rules. Each falls back to the other when it finds nothing. */
export const multilingual = (routeArabic) => (text) => {
  const arabic = /\p{Script=Arabic}/u.test(String(text)), first = arabic ? routeArabic : routeLatin, second = arabic ? routeLatin : routeArabic;
  const r = first(text); if (r.tree) return r; const x = second(text); return x.tree ? x : r;
};
