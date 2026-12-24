'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');

const PORT = process.env.PORT || 3000;
const ROOT = __dirname;
const questionsData = JSON.parse(fs.readFileSync(path.join(ROOT, 'questions.json'), 'utf8'));
// Format actuel : { themes: [{ id, label, icon, questions: [...] }] }
// Ancien format accepté : { questions: [...] } (regroupé par category)
const THEMES = Array.isArray(questionsData.themes) ? questionsData.themes.map(t => ({
  id: String(t.id), label: String(t.label || t.id), icon: t.icon || '❓', duration: Number(t.duration) > 0 ? Number(t.duration) : null,
  questions: (t.questions || []).map((q, qi) => ({ ...q, qid: String(t.id) + '#' + qi, category: q.category || t.label, themeId: String(t.id), themeLabel: String(t.label || t.id), duration: Number(q.duration) > 0 ? Number(q.duration) : (Number(t.duration) > 0 ? Number(t.duration) : null) }))
})) : [...new Set((questionsData.questions || []).map(q => q.category || 'Divers'))].map((label, i) => ({
  id: 'theme' + i, label, icon: '❓',
  questions: questionsData.questions.filter(q => (q.category || 'Divers') === label).map((q, qi) => ({ ...q, qid: 'theme' + i + '#' + qi, themeId: 'theme' + i, themeLabel: label }))
}));
const ALL_QUESTIONS = THEMES.flatMap(t => t.questions);
function cleanThemes(list) {
  const ids = Array.isArray(list) ? list.filter(id => THEMES.some(t => t.id === id)) : [];
  return ids.length ? [...new Set(ids)] : THEMES.map(t => t.id);
}
function poolFor(themeIds) { return THEMES.filter(t => themeIds.includes(t.id)).flatMap(t => t.questions); }
const FAMILY_THEME_ID = 'famille';
// ---- Questionnaire famille en direct, dynamique ----
// Tout joueur connecté, quel que soit le prénom saisi (Jean-Loup,
// Tati Nathalie, un invité inconnu…), peut être le sujet de questions
// directes et donne lui-même sa vraie réponse. Aucune liste fermée.
// Seuls cas spéciaux : Alycia (A-L-Y-C-I-A, petite) et Aphrodite (chienne)
// ne répondent pas elles-mêmes. Alycia n'est tirée que si Clara est
// connectée (Clara répond pour elle) ; Aphrodite n'est tirée que si Kevin
// est connecté (Kevin répond pour elle). Sinon, elles ne sont pas tirées.
function deName(person){return /^[AEIOUYÀÂÉÈÊËÎÏÔÖÙÛÜ]/i.test(person.name)?'d’'+person.name:'de '+person.name;}
function relSuffix(person){return person.relation?' ('+person.relation+')':'';}
const FAMILY_SPECIAL_SUBJECTS = [
  { id:'alycia', name:'Alycia', kind:'child', relation:'la fille de Clara', proxyName:'clara', proxyLabel:'Clara, sa maman' },
  { id:'aphrodite', name:'Aphrodite', kind:'dog', relation:'la chienne de Kevin', proxyName:'kevin', proxyLabel:'Kevin, son maître' }
];
const FAMILY_LIVE_TEMPLATES = [
  { id:'taille', kind:'numeric', unit:'cm', inputMode:'decimal', placeholder:'Ex. 163', offsets:[-8,-6,-4,-3,3,4,6,8],
    question:p=>p.kind==='dog'?`Quelle est la taille au garrot ${deName(p)}${relSuffix(p)} ?`:`Quelle est la taille ${deName(p)}${relSuffix(p)} ?`,
    prompt:p=>p.kind==='dog'?'Écris sa taille au garrot en centimètres, par exemple 45.':p.kind==='child'?'Écris sa taille en centimètres, par exemple 92.':'Écris ta taille en centimètres, par exemple 163 (1m63 est accepté).' },
  { id:'poids', kind:'numeric', unit:'kg', inputMode:'decimal', placeholder:'Ex. 70', offsets:[-9,-6,-4,-3,3,4,6,9],
    question:p=>`Combien pèse ${p.name}${relSuffix(p)} ?`,
    prompt:p=>p.kind==='adult'?'Écris ton poids en kilos, par exemple 70.':'Écris son poids en kilos, par exemple 12.' },
  { id:'age', kind:'numeric', unit:'ans', inputMode:'numeric', placeholder:'Ex. 42', offsets:[-6,-4,-3,-2,2,3,4,6],
    question:p=>`Quel âge a ${p.name}${relSuffix(p)} ?`,
    prompt:p=>p.kind==='adult'?'Écris ton âge en années, par exemple 42.':'Écris son âge en années, par exemple 2.' },
  { id:'pointure', kind:'numeric', unit:'', inputMode:'decimal', placeholder:'Ex. 42', offsets:[-3,-2,-1,1,2,3], kinds:['adult'],
    question:p=>`Quelle est la pointure ${deName(p)}${relSuffix(p)} ?`,
    prompt:()=>'Écris ta pointure, par exemple 42.' },
  { id:'yeux', kind:'choice', placeholder:'Ex. marron', decoys:['marron','bleus','verts','noisette','gris','noirs'],
    question:p=>`De quelle couleur sont les yeux ${deName(p)}${relSuffix(p)} ?`,
    prompt:p=>p.kind==='adult'?'Écris la couleur de tes yeux, en un mot simple.':'Écris la couleur de ses yeux, en un mot simple.' },
  { id:'cheveux', kind:'choice', placeholder:'Ex. châtains', kinds:['adult','child'], decoys:['blonds','bruns','châtains','noirs','roux','gris','blancs'],
    question:p=>`De quelle couleur sont les cheveux ${deName(p)}${relSuffix(p)} ?`,
    prompt:p=>p.kind==='adult'?'Écris la couleur de tes cheveux, en un mot simple.':'Écris la couleur de ses cheveux, en un mot simple.' },
  { id:'pelage', kind:'choice', placeholder:'Ex. noir et feu', kinds:['dog'], decoys:['noir','blanc','fauve','marron','gris','noir et feu','tricolore'],
    question:p=>`De quelle couleur est le pelage ${deName(p)}${relSuffix(p)} ?`,
    prompt:()=>'Écris la couleur de son pelage, en quelques mots simples.' },
  { id:'couleur-preferee', kind:'choice', placeholder:'Ex. bleu', kinds:['adult','child'], decoys:['bleu','rouge','vert','jaune','rose','violet','orange','noir','blanc'],
    question:p=>`Quelle est la couleur préférée ${deName(p)}${relSuffix(p)} ?`,
    prompt:p=>p.kind==='adult'?'Écris ta couleur préférée, en un mot.':'Écris sa couleur préférée, en un mot.' },
  { id:'chanson-preferee', kind:'text', placeholder:'Ex. Ramona', kinds:['adult','child'],
    decoys:['La Vie en rose','Ramona','Douce France','Les Champs-Élysées','La Mer','Petit papa Noël','Frère Jacques','Au clair de la lune','Mistral gagnant','Emmenez-moi'],
    question:p=>p.kind==='child'?`Quelle est la chanson ou comptine préférée ${deName(p)}${relSuffix(p)} ?`:`Quelle est la chanson préférée ${deName(p)}${relSuffix(p)} ?`,
    prompt:p=>p.kind==='adult'?'Écris juste le titre de ta chanson préférée.':'Écris juste le titre de sa chanson ou comptine préférée.' },
  { id:'plat-prefere', kind:'text', placeholder:'Ex. la daube', decoys:['la pizza','les pâtes','le couscous','la daube','la bouillabaisse','le poulet rôti','les sushis','la raclette','le burger','la salade niçoise','les croquettes','le fromage'],
    question:p=>p.kind==='dog'?`Quel est le plat ou la friandise préférée ${deName(p)}${relSuffix(p)} ?`:`Quel est le plat préféré ${deName(p)}${relSuffix(p)} ?`,
    prompt:p=>p.kind==='adult'?'Écris juste le nom de ton plat préféré.':p.kind==='dog'?'Écris juste son plat ou sa friandise préférée.':'Écris juste le nom de son plat préféré.' },
  { id:'ville', kind:'text', placeholder:'Ex. Fuveau', kinds:['adult'], decoys:['Fuveau','Aix-en-Provence','Marseille','Paris','Lyon','Nice','Toulon','Avignon','Montpellier','Bordeaux'],
    question:p=>`Dans quelle ville habite ${p.name}${relSuffix(p)} ?`,
    prompt:()=>'Écris juste le nom de ta ville.' },
  { id:'passion', kind:'text', placeholder:'Ex. la course à pied', kinds:['adult','child'],
    decoys:['la course à pied','le football','la musique','le jardinage','la cuisine','les voyages','le vélo','la lecture','la pêche','la pétanque','le dessin','les jeux vidéo'],
    question:p=>`Quelle est la grande passion ${deName(p)}${relSuffix(p)} ?`,
    prompt:p=>p.kind==='adult'?'Écris ta passion en quelques mots simples.':'Écris sa passion en quelques mots simples.' },
  { id:'jeu-prefere', kind:'text', placeholder:'Ex. la balle', kinds:['child','dog'], decoys:['la balle','la peluche','les cubes','la poupée','le ballon','la corde à tirer','le toboggan','les petites voitures'],
    question:p=>`Quel est le jeu ou jouet préféré ${deName(p)}${relSuffix(p)} ?`,
    prompt:()=>'Écris son jeu ou jouet préféré en quelques mots simples.' },
  { id:'metier-activite', kind:'text', placeholder:'Ex. infirmière', kinds:['adult'],
    decoys:['enseignant','infirmier','commerçant','retraité','agriculteur','informaticien','artisan','fonctionnaire','conducteur','coiffeur'],
    question:p=>`Quel est le métier ou l’activité principale ${deName(p)}${relSuffix(p)} ?`,
    prompt:()=>'Écris ton métier ou ton activité principale en quelques mots simples.' },
  { id:'animal-prefere', kind:'choice', placeholder:'Ex. le chien', kinds:['adult','child'], decoys:['le chien','le chat','le cheval','le lapin','le dauphin','le lion','le panda','l’oiseau'],
    question:p=>`Quel est l’animal préféré ${deName(p)}${relSuffix(p)} ?`,
    prompt:p=>p.kind==='adult'?'Écris ton animal préféré, en un ou deux mots.':'Écris son animal préféré, en un ou deux mots.' },
  { id:'dessert-prefere', kind:'text', placeholder:'Ex. la tarte au citron', kinds:['adult','child'],
    decoys:['la tarte au citron','le fondant au chocolat','la crème brûlée','le tiramisu','la glace à la vanille','les profiteroles','la tarte aux pommes','le fraisier'],
    question:p=>`Quel est le dessert préféré ${deName(p)}${relSuffix(p)} ?`,
    prompt:p=>p.kind==='adult'?'Écris juste le nom de ton dessert préféré.':'Écris juste le nom de son dessert préféré.' },
  { id:'boisson-preferee', kind:'text', placeholder:'Ex. le café', kinds:['adult','child'],
    decoys:['le café','le thé','le jus d’orange','l’eau pétillante','le chocolat chaud','la limonade','le jus de pomme','le lait'],
    question:p=>`Quelle est la boisson préférée ${deName(p)}${relSuffix(p)} ?`,
    prompt:p=>p.kind==='adult'?'Écris juste le nom de ta boisson préférée.':'Écris juste le nom de sa boisson préférée.' },
  { id:'film-prefere', kind:'text', placeholder:'Ex. Le Grand Bleu', kinds:['adult','child'],
    decoys:['Le Grand Bleu','Amélie Poulain','Les Visiteurs','Titanic','Le Roi Lion','Astérix et Obélix','Intouchables','Le Fabuleux Destin d’Amélie Poulain','La Grande Vadrouille'],
    question:p=>`Quel est le film préféré ${deName(p)}${relSuffix(p)} ?`,
    prompt:p=>p.kind==='adult'?'Écris juste le titre de ton film préféré.':'Écris juste le titre de son film préféré.' },
  { id:'sport-activite', kind:'text', placeholder:'Ex. la pétanque', kinds:['adult','child'],
    decoys:['la pétanque','le football','le tennis','la natation','le vélo','la course à pied','le rugby','le judo','la danse','la randonnée'],
    question:p=>`Quel sport ou quelle activité ${p.name}${relSuffix(p)} préfère ?`,
    prompt:p=>p.kind==='adult'?'Écris ton sport ou ton activité préférée en quelques mots.':'Écris son sport ou son activité préférée en quelques mots.' },
  { id:'saison-preferee', kind:'choice', placeholder:'Ex. l’été', kinds:['adult','child'], decoys:['le printemps','l’été','l’automne','l’hiver'],
    question:p=>`Quelle est la saison préférée ${deName(p)}${relSuffix(p)} ?`,
    prompt:p=>p.kind==='adult'?'Écris ta saison préférée.':'Écris sa saison préférée.' },
  { id:'mois-anniversaire', kind:'choice', placeholder:'Ex. décembre', decoys:['janvier','février','mars','avril','mai','juin','juillet','août','septembre','octobre','novembre','décembre'],
    question:p=>`En quel mois tombe l’anniversaire ${deName(p)}${relSuffix(p)} ?`,
    prompt:p=>p.kind==='adult'?'Écris juste le mois de ton anniversaire.':'Écris juste le mois de son anniversaire.' },
  { id:'lieu-vacances', kind:'text', placeholder:'Ex. la mer', kinds:['adult','child'],
    decoys:['la mer','la montagne','la campagne','la Provence','la Corse','l’Italie','l’Espagne','le bord d’un lac'],
    question:p=>`Quel est le lieu de vacances préféré ${deName(p)}${relSuffix(p)} ?`,
    prompt:p=>p.kind==='adult'?'Écris ton lieu de vacances préféré en quelques mots.':'Écris son lieu de vacances préféré en quelques mots.' },
  // ---- Questions directes rigolotes, sans risque (adultes connectés) ----
  // Fausses réponses toujours du même type que la vraie (plat, excuse,
  // folie, surnom, titre, talent, aliment, animal, cadeau, phobie, métier,
  // célébrité) et plausibles, pour ne pas deviner par élimination.
  // Aucune ne désigne une personne de la famille absente de la soirée.
  // Volontairement exclues : échanger sa vie avec quelqu'un de la famille
  // et les circonstances d'une rencontre amoureuse.
  { id:'plat-honteux', kind:'text', placeholder:'Ex. les pâtes au ketchup', kinds:['adult'],
    decoys:['les pâtes au ketchup','les frites à la mayonnaise','le sandwich au chocolat','les chips au vinaigre','la pizza à l’ananas','les sardines à l’huile','le fromage fondu sur tout','les cornichons au petit déjeuner','le riz au lait de la cantine','les knacks froides'],
    question:p=>`Quel est le plat honteux que ${p.name}${relSuffix(p)} adore en secret ?`,
    prompt:()=>'Écris juste le nom de ton plat honteux préféré, en quelques mots.' },
  { id:'pire-excuse-retard', kind:'text', placeholder:'Ex. mon réveil n’a pas sonné', kinds:['adult'],
    decoys:['mon réveil n’a pas sonné','j’étais coincé dans les embouteillages','mon chat a caché mes clés','je me suis trompé de jour','ma voiture ne démarrait plus','j’ai raté le bus de justesse','mon téléphone était déchargé','je cherchais mes lunettes partout','le chien a mangé mon agenda','je pensais que c’était demain'],
    question:p=>`Quelle est la pire excuse que ${p.name}${relSuffix(p)} a inventée pour arriver en retard ?`,
    prompt:()=>'Écris ta pire excuse en quelques mots, comme tu la raconterais.' },
  { id:'premiere-folie-loto', kind:'text', placeholder:'Ex. une maison avec piscine', kinds:['adult'],
    decoys:['une maison avec piscine','un voyage autour du monde','une voiture de sport','un bateau pour la Méditerranée','une villa avec vue sur la mer','un tour du monde en première classe','une maison à la campagne','un camping-car tout équipé','une piscine chauffée toute l’année','un appartement face à la mer'],
    question:p=>`Si ${p.name}${relSuffix(p)} gagnait au loto demain, quelle serait sa première folie ?`,
    prompt:()=>'Écris ta première folie en quelques mots, par exemple une maison avec piscine.' },
  { id:'surnom-enfant', kind:'text', placeholder:'Ex. Loulou', kinds:['adult'],
    decoys:['Minou','Loulou','Chouchou','Titi','Bibi','Doudou','Nanou','Mimi','Coco','Pépito','Fifi','Riri'],
    question:p=>`Quel surnom donnait-on à ${p.name}${relSuffix(p)} quand il ou elle était enfant ?`,
    prompt:()=>'Écris juste ton surnom d’enfant.' },
  { id:'chanson-honteuse', kind:'text', placeholder:'Ex. La Macarena', kinds:['adult'],
    decoys:['La Macarena','La danse des canards','Alexandrie Alexandra','Les démons de minuit','Voyage voyage','La chenille','Le petit bonhomme en mousse','Waka Waka','Dragostea Din Tei','Barbie Girl','La lambada','Le twist'],
    question:p=>`Quelle chanson honteuse ${p.name}${relSuffix(p)} connaît par cœur ?`,
    prompt:()=>'Écris juste le titre de cette chanson honteuse.' },
  { id:'talent-inutile', kind:'text', placeholder:'Ex. remuer les oreilles', kinds:['adult'],
    decoys:['remuer les oreilles','jongler avec des oranges','imiter le cri du coq','siffler très fort','faire tenir une cuillère sur son nez','plier la langue en tube','imiter les accents','faire des bulles avec un chewing-gum','marcher sur les mains','rouler les yeux dans tous les sens'],
    question:p=>`Quel est le talent inutile préféré ${deName(p)}${relSuffix(p)} ?`,
    prompt:()=>'Écris ton talent inutile en quelques mots.' },
  { id:'chose-bizarre-mangee', kind:'text', placeholder:'Ex. des escargots', kinds:['adult'],
    decoys:['des escargots','des cuisses de grenouille','des tripes','du fromage très fort','des insectes grillés','des huîtres','de la cervelle','des pieds de porc','du boudin noir','des anchois entiers'],
    question:p=>`Quelle est la chose la plus bizarre que ${p.name}${relSuffix(p)} a mangée ?`,
    prompt:()=>'Écris juste ce que tu as mangé de plus bizarre, en quelques mots.' },
  { id:'animal-rigolo', kind:'text', placeholder:'Ex. le renard', kinds:['adult'],
    decoys:['le renard','le chat','le chien','le cheval','le dauphin','le lion','le panda','le loup','l’aigle','le singe','la tortue','le hibou'],
    question:p=>`Si ${p.name}${relSuffix(p)} était un animal, lequel serait-il ou serait-elle ?`,
    prompt:()=>'Écris juste le nom de l’animal, par exemple le renard.' },
  { id:'pire-cadeau-noel', kind:'text', placeholder:'Ex. des chaussettes', kinds:['adult'],
    decoys:['des chaussettes','un pull trop petit','un parfum qui ne lui plaisait pas','un livre déjà lu','une bougie parfumée','un mug rigolo','des gants trop grands','un agenda de l’année passée','une cravate à motifs','un coffret de savons'],
    question:p=>`Quel est le pire cadeau de Noël que ${p.name}${relSuffix(p)} a reçu ?`,
    prompt:()=>'Écris juste le nom de ce cadeau, en quelques mots.' },
  { id:'phobie-ridicule', kind:'text', placeholder:'Ex. les araignées', kinds:['adult'],
    decoys:['les araignées','les clowns','les pigeons','le vide','les serpents','les aiguilles','les souris','les guêpes','les orages','les ascenseurs'],
    question:p=>`Quelle est la phobie la plus ridicule ${deName(p)}${relSuffix(p)} ?`,
    prompt:()=>'Écris juste ce qui te fait peur, en quelques mots.' },
  { id:'metier-reve-enfant', kind:'text', placeholder:'Ex. astronaute', kinds:['adult'],
    decoys:['astronaute','pompier','vétérinaire','chanteur','footballeur','explorateur','pilote d’avion','médecin','pâtissier','archéologue'],
    question:p=>`Quel métier ${p.name}${relSuffix(p)} rêvait de faire quand il ou elle était enfant ?`,
    prompt:()=>'Écris juste le nom de ce métier rêvé.' },
  { id:'celebrite-diner', kind:'text', placeholder:'Ex. Omar Sy', kinds:['adult'],
    decoys:['Omar Sy','Jean Dujardin','Marion Cotillard','Gad Elmaleh','Sophie Marceau','Zinédine Zidane','Céline Dion','Johnny Hallyday','Dany Boon','Juliette Binoche','Jean Reno','Mylène Farmer'],
    question:p=>`Quelle célébrité ${p.name}${relSuffix(p)} aimerait inviter à dîner ?`,
    prompt:()=>'Écris juste le nom de cette célébrité.' }
];
function familyTemplatesFor(person) {
  return FAMILY_LIVE_TEMPLATES.filter(t => !t.kinds || t.kinds.includes(person.kind));
}
function poolSizeFor(themeIds) {
  // Famille dynamique : le nombre exact dépend des joueurs connectés au
  // démarrage (max 30 joueurs + 2 sujets spéciaux). Plafond de création.
  return THEMES.filter(t => themeIds.includes(t.id)).reduce((sum,t) =>
    sum + t.questions.length + (t.id === FAMILY_THEME_ID
      ? FAMILY_LIVE_TEMPLATES.length * 32 : 0), 0);
}
function themeMeta(t) {
  const meta = { id:t.id, label:t.label, icon:t.icon, count:t.questions.length, duration:t.duration };
  if (t.id === FAMILY_THEME_ID) {
    meta.live = true;
    meta.fixedCount = t.questions.length;
    meta.liveTemplateCount = FAMILY_LIVE_TEMPLATES.length;
    meta.liveDynamic = true;
    meta.liveSpecialSubjects = FAMILY_SPECIAL_SUBJECTS.map(p => p.name);
  }
  return meta;
}
const THEME_META = THEMES.map(themeMeta);
// Mini-questions de déblocage : faciles, amusantes, oui/non, sans points.
// La bonne réponse reste côté serveur ; un seul essai par blocage.
const UNBLOCK_QUESTIONS = [
  ['Le soleil se lève-t-il à l’est ?', true], ['Un chat peut-il miauler ?', true],
  ['La neige est-elle généralement blanche ?', true], ['Un poisson a-t-il besoin d’eau pour nager ?', true],
  ['Le Père Noël porte-t-il traditionnellement du rouge ?', true], ['Une semaine compte-t-elle sept jours ?', true],
  ['Le citron est-il un agrume ?', true], ['Un vélo a-t-il habituellement deux roues ?', true],
  ['La mer Méditerranée borde-t-elle le sud de la France ?', true], ['Un chien peut-il aboyer ?', true],
  ['Le chocolat peut-il fondre au soleil ?', true], ['Une araignée a-t-elle huit pattes ?', true],
  ['Le mistral est-il un vent du sud de la France ?', true], ['Un avion peut-il voler ?', true],
  ['Les olives poussent-elles sur des oliviers ?', true], ['Un bébé peut-il pleurer ?', true],
  ['La lune brille-t-elle dans le ciel la nuit ?', true], ['Un train peut-il rouler sur des rails ?', true],
  ['Le fromage peut-il être fait avec du lait ?', true], ['Une grenouille peut-elle sauter ?', true],
  ['Les pingouins vivent-ils naturellement dans le désert du Sahara ?', false],
  ['Un éléphant est-il plus petit qu’une souris ?', false],
  ['Le feu est-il froid au toucher ?', false], ['Une voiture avance-t-elle normalement sans roues ?', false],
  ['Les poissons respirent-ils avec des poumons comme les humains ?', false],
  ['Le sucre a-t-il un goût salé ?', false], ['Un oiseau a-t-il quatre ailes ?', false],
  ['La glace est-elle plus chaude que l’eau bouillante ?', false],
  ['Les vaches pondent-elles des œufs ?', false], ['Un bateau est-il fait pour rouler sur l’autoroute ?', false],
  ['Le ciel est-il vert fluo tous les jours ?', false], ['Une banane est-elle bleue à maturité ?', false],
  ['Les escargots courent-ils plus vite que les guépards ?', false],
  ['Un livre peut-il se lire tout seul à voix haute sans appareil ?', false],
  ['La Provence se trouve-t-elle au pôle Nord ?', false], ['Un parapluie sert-il à se protéger de la pluie ?', true],
  ['Les abeilles peuvent-elles produire du miel ?', true], ['Un cheval peut-il galoper ?', true],
  ['Les étoiles sont-elles visibles en plein jour depuis une plage ensoleillée ?', false],
  ['Un croissant est-il une viennoiserie ?', true]
].map(([question, answer], i) => ({ id: 'unblock#' + i, question, answer }));
const BLOCK_PHOTO_MS = 8000;
const BLOCKS_PER_ROUND = 2;
// Lots du gagnant : les photos vivent dans public/lot/, mais elles ne sont
// JAMAIS servies en statique. À la fin de chaque manche, le gagnant voit
// d'abord la bannière « Bravo, vous avez gagné ! » et attend : l'administrateur
// voit tous les lots disponibles (photos) et choisit celui adapté au gagnant.
// Le gagnant ne découvre le lot choisi qu'après ce choix, via
// POST /api/prize-photo (gagnant authentifié uniquement).
// Catalogue automatique : chaque photo déposée dans public/lot/ devient un
// lot (nom de fichier parlant = libellé, ex. bouteille-de-vin.jpg).
// Cas spéciaux mystère : ingredient-lot.jpg = achard citron (réponse serveur :
// « achard » + « citron », ordre libre, accents/casse/pluriels ignorés) et
// lot-mystere-2.jpg et lot-mystere-3.jpg = écorces de chocolat Jeff de
// Bruges (toute réponse contenant « chocolat » est acceptée : chocolat,
// tablette de chocolat, pain de chocolat…) et lot-mystere-4.jpg = sucette
// Père Noël en chocolat (réponse : « Père Noël » ET « chocolat »,
// « chocolat » seul refusé), lot-mystere-5.jpg = bonbons menthe pastèque
// (menthe/mints/bonbon(s)/pastèque/watermelon acceptés) et
// lot-mystere-6.jpg = M&M's cookie dough (m&m/mms/bonbon chocolat acceptés),
// lot-mystere-7.jpg = mochi fraise cheesecake (réponse « mochi »).
// Les autres lots se révèlent directement.
const PRIZE_DIR = path.join(ROOT, 'public', 'lot');
const MYSTERY_PRIZES = {
  'ingredient-lot.jpg': {
    id: 'achard-citron',
    label: 'Achard citron maison (ingrédient mystère)',
    question: "Cet ingrédient a participé au lot que vous avez gagné. Trouvez ce que c'est.",
    answerHint: 'Réponse en deux mots. Accents, majuscules et pluriels ne comptent pas.',
    photoAlt: 'Photo de l’ingrédient mystère du lot',
    solvedText: 'Vous avez trouvé l’ingrédient mystère.',
    adminNote: 'Lot mystère : le gagnant devra deviner l’ingrédient'
  },
  'lot-mystere-2.jpg': {
    id: 'lot-mystere-2',
    label: 'Écorce de chocolat Jeff de Bruges — groseilles, fraises, noisettes (lot mystère)',
    question: 'Des groseilles, des fraises et des noisettes sont collées sur moi. Devinez ce que c’est.',
    answerHint: 'Un mot suffit, si vous trouvez de quoi je suis faite.',
    photoAlt: 'Photo du lot mystère à deviner',
    solvedText: 'Vous avez trouvé : c’est du chocolat !',
    adminNote: 'Lot mystère : le gagnant devra deviner ce que c’est'
  },
  'lot-mystere-3.jpg': {
    id: 'lot-mystere-3',
    label: 'Écorce de chocolat Jeff de Bruges — fraises, mangues, kiwi, noisettes (lot mystère)',
    question: 'Des fraises, des mangues, du kiwi, des noisettes sont collés sur moi. Devinez ce que c’est.',
    answerHint: 'Un mot suffit, si vous trouvez de quoi je suis faite.',
    photoAlt: 'Photo du lot mystère à deviner',
    solvedText: 'Vous avez trouvé : c’est du chocolat !',
    adminNote: 'Lot mystère : le gagnant devra deviner ce que c’est'
  },
  'lot-mystere-4.jpg': {
    id: 'lot-mystere-4',
    label: 'Sucette Père Noël en chocolat (lot mystère)',
    question: 'J’ai une barbe blanche mais je fonds à la chaleur. Devinez ce que c’est.',
    answerHint: 'Réponse en deux idées : qui suis-je, et de quoi suis-je fait ?',
    photoAlt: 'Photo du lot mystère à deviner',
    solvedText: 'Vous avez trouvé : un Père Noël en chocolat !',
    adminNote: 'Lot mystère : le gagnant devra deviner ce que c’est'
  },
  'lot-mystere-5.jpg': {
    id: 'lot-mystere-5',
    label: 'Bonbons menthe pastèque (lot mystère)',
    question: 'Ça arrache ma bouche. Devinez ce que c’est.',
    answerHint: 'Un mot suffit, si vous trouvez ce que je suis.',
    photoAlt: 'Photo du lot mystère à deviner',
    solvedText: 'Vous avez trouvé : des bonbons menthe pastèque !',
    adminNote: 'Lot mystère : le gagnant devra deviner ce que c’est'
  },
  'lot-mystere-6.jpg': {
    id: 'lot-mystere-6',
    label: "M&M's cookie dough (lot mystère)",
    question: 'Je suis rond, coloré, et je croque sous la dent. Devinez ce que c’est.',
    answerHint: 'Un mot suffit, si vous trouvez ce que je suis.',
    photoAlt: 'Photo du lot mystère à deviner',
    solvedText: "Vous avez trouvé : des M&M's cookie dough !",
    adminNote: 'Lot mystère : le gagnant devra deviner ce que c’est'
  },
  'lot-mystere-7.jpg': {
    id: 'lot-mystere-7',
    label: 'Mochi fraise cheesecake (lot mystère)',
    question: 'Je suis moelleux, je viens d’Asie et je cache un cœur fondant. Devinez ce que c’est.',
    answerHint: 'Un mot suffit, si vous trouvez ce que je suis.',
    photoAlt: 'Photo du lot mystère à deviner',
    solvedText: 'Vous avez trouvé : un mochi fraise cheesecake !',
    adminNote: 'Lot mystère : le gagnant devra deviner ce que c’est'
  }
};
const PRIZE_TYPES = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };
function prizeLabelFromFile(file) {
  const base = file.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').trim();
  return base ? base.charAt(0).toUpperCase() + base.slice(1) : file;
}
// Stock des lots : achard citron en 3 exemplaires, les autres lots en 1.
// Le stock est décompté au choix de l'administrateur et rendu s'il change
// de lot avant que le lot mystère soit trouvé. Lot épuisé = désactivé.
// Remis à plein par le reset soirée administrateur ; perdu au redémarrage.
const PRIZE_STOCK_TOTAL = { 'achard-citron': 3 };
const prizeStockUsed = new Map();
function prizeStockRemaining(id) {
  const total = PRIZE_STOCK_TOTAL[id] || 1;
  return Math.max(0, total - (prizeStockUsed.get(id) || 0));
}
function prizeCatalog(chosenId) {
  let files = [];
  try { files = fs.readdirSync(PRIZE_DIR); } catch (_) {}
  const lots = [];
  for (const file of files.sort((a, b) => a.localeCompare(b))) {
    const ext = path.extname(file).toLowerCase();
    if (!PRIZE_TYPES[ext] || file.startsWith('.')) continue;
    const id = file.replace(/\.[^.]+$/, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    if (!id || lots.some(l => l.id === id)) continue;
    const mystery = MYSTERY_PRIZES[file.toLowerCase()] || null;
    const lotId = mystery ? mystery.id : id;
    const stockTotal = PRIZE_STOCK_TOTAL[lotId] || 1;
    const stockRemaining = prizeStockRemaining(lotId);
    lots.push({ id: lotId, file,
      label: mystery ? mystery.label : prizeLabelFromFile(file),
      kind: mystery ? 'mystery' : 'direct',
      // Épuisé = désactivé, sauf le lot déjà choisi pour cette manche
      // (sa photo doit rester visible côté admin et gagnant).
      available: stockRemaining > 0 || lotId === chosenId,
      stockTotal, stockRemaining,
      ...(mystery ? { question: mystery.question, answerHint: mystery.answerHint,
        photoAlt: mystery.photoAlt, solvedText: mystery.solvedText, adminNote: mystery.adminNote } : {}) });
  }
  lots.sort((a, b) => (a.kind === 'mystery' ? -1 : b.kind === 'mystery' ? 1 : a.label.localeCompare(b.label)));
  // Emplacements des lots à venir : photos que Nicolas enverra/déposera.
  // Un fichier lot-2.jpg (etc.) déposé dans public/lot/ remplace l'emplacement.
  for (const n of [2, 3, 4]) {
    if (!lots.some(l => l.id === 'lot-' + n))
      lots.push({ id: 'lot-' + n, file: null, label: 'Lot ' + n + ' — photo à venir', kind: 'direct', available: false, stockTotal: 0, stockRemaining: 0 });
  }
  return lots;
}
function prizeById(id) { return prizeCatalog().find(l => l.id === String(id || '')) || null; }
function servePrizePhoto(res, lot) {
  const full = path.join(PRIZE_DIR, path.basename(lot.file));
  if (!fs.existsSync(full)) return false;
  res.writeHead(200, { 'Content-Type': PRIZE_TYPES[path.extname(lot.file).toLowerCase()] || 'image/jpeg',
    'Content-Length': fs.statSync(full).size, 'Cache-Control': 'private, no-store' });
  fs.createReadStream(full).pipe(res);
  return true;
}
function normalizePrizeAnswer(value) {
  return String(value || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
    .split(/\s+/).filter(Boolean)
    .map(word => word.length > 3 && word.endsWith('s') ? word.slice(0, -1) : word);
}
function checkPrizeAnswer(lot, value) {
  const words = normalizePrizeAnswer(value);
  if (lot && lot.id === 'lot-mystere-4') {
    // Sucette : « Père Noël » ET « chocolat » obligatoires,
    // « chocolat » seul (ou « Père Noël » seul) refusé.
    const joined = words.join(' ');
    const hasPereNoel = joined.includes('pere noel');
    const hasChocolat = joined.includes('chocolat');
    const correct = hasPereNoel && hasChocolat;
    return { correct, hint: correct ? null : hasChocolat && !hasPereNoel
      ? 'Indice : ce n’est pas seulement du chocolat… qui suis-je, avec ma barbe blanche ?'
      : hasPereNoel && !hasChocolat
        ? 'Indice : oui pour le personnage à la barbe blanche, mais de quoi suis-je fait, moi qui fonds à la chaleur ?'
        : 'Indice : ma barbe blanche fond à la chaleur… qui suis-je, et de quoi suis-je fait ?' };
  }
  if (lot && (lot.id === 'lot-mystere-2' || lot.id === 'lot-mystere-3')) {
    // Écorces de chocolat : toute réponse contenant « chocolat » gagne
    // (chocolat, tablette de chocolat, pain de chocolat…).
    const correct = words.join(' ').includes('chocolat');
    const toppings = lot.id === 'lot-mystere-3'
      ? 'les fraises, les mangues, le kiwi et les noisettes'
      : 'les groseilles, les fraises et les noisettes';
    return { correct,
      hint: correct ? null : 'Indice : regardez bien de quoi je suis faite, sous ' + toppings + '.' };
  }
  if (lot && lot.id === 'lot-mystere-5') {
    const joined = words.join(' ');
    const correct = ['menthe', 'mint', 'bonbon', 'pasteque', 'watermelon'].some(w => joined.includes(w));
    return { correct, hint: correct ? null : 'Indice : ça arrache la bouche, c’est frais et fruité…' };
  }
  if (lot && lot.id === 'lot-mystere-6') {
    const raw = String(value || '').toLowerCase();
    const joined = words.join(' ');
    const correct = raw.includes('m&m') || joined.includes('mms') || joined.includes('bonbon chocolat');
    return { correct, hint: correct ? null : 'Indice : rond, coloré, et ça croque sous la dent…' };
  }
  if (lot && lot.id === 'lot-mystere-7') {
    const correct = words.join(' ').includes('mochi');
    return { correct, hint: correct ? null : 'Indice : moelleux, venu d’Asie, avec un cœur fondant…' };
  }
  const hasAchard = words.includes('achard') || words.includes('hachard');
  const hasCitron = words.includes('citron');
  const correct = hasAchard && hasCitron;
  return { correct, hasAchard, hasCitron,
    hint: correct ? null : hasCitron && !hasAchard
      ? 'Indice : ce n’est pas seulement « citron ». Il faut nommer la préparation complète, en deux mots.'
      : hasAchard && !hasCitron
        ? 'Indice : il manque le deuxième mot, celui de l’ingrédient en photo.'
        : 'Indice : la réponse tient en deux mots, dont l’ingrédient en photo.' };
}
function prizeStateFor(game, me) {
  if (!game || game.phase !== 'finished' || !game.prize || !me) return null;
  if (!game.prize.winnerIds.includes(me.id)) return null;
  const chosen = game.prize.chosenId ? prizeById(game.prize.chosenId) : null;
  return {
    isWinner: true,
    tied: game.prize.winnerIds.length > 1,
    winnerNames: game.prize.winnerIds.map(pid => (game.players.get(pid) || {}).name).filter(Boolean),
    round: game.prize.round,
    // Tant que l'administrateur n'a pas choisi, le gagnant ne voit que la
    // bannière de victoire et l'attente : ni photo, ni libellé, ni question.
    status: chosen ? 'chosen' : 'waiting-choice',
    // Pour le lot mystère, le libellé reste caché jusqu'à la bonne réponse.
    chosen: chosen ? { id: chosen.id, kind: chosen.kind,
      label: chosen.kind === 'mystery' ? 'Lot mystère' : chosen.label,
      ...(chosen.kind === 'mystery' ? { question: chosen.question, answerHint: chosen.answerHint,
        photoAlt: chosen.photoAlt, solvedText: chosen.solvedText } : {}) } : null,
    solved: game.prize.solvedIds.includes(me.id)
  };
}
// Vue administrateur/hôte : tous les lots disponibles avec photos, pour
// choisir celui adapté au gagnant. Jamais envoyée aux autres joueurs.
function adminPrizeStateFor(game, me) {
  if (!game || game.phase !== 'finished' || !game.prize || !me || me.id !== game.hostId) return null;
  return {
    round: game.prize.round,
    winnerNames: game.prize.winnerIds.map(pid => (game.players.get(pid) || {}).name).filter(Boolean),
    chosenId: game.prize.chosenId || null,
    solvedNames: game.prize.solvedIds.map(pid => (game.players.get(pid) || {}).name).filter(Boolean),
    catalog: prizeCatalog(game.prize.chosenId).map(l => ({ id: l.id, label: l.label, kind: l.kind, available: l.available,
      stockTotal: l.stockTotal, stockRemaining: l.stockRemaining, hasPhoto: !!l.file,
      ...(l.adminNote ? { adminNote: l.adminNote } : {}) }))
  };
}
function freshJokers() { return { double: true, block: BLOCKS_PER_ROUND, fifty: true, steal: true }; }
const games = new Map();
// Historique des scores de la soirée, TOUTES parties et manches confondues
// (en mémoire serveur : effacé par le reset soirée admin ou un redémarrage).
// Une entrée par manche terminée, même si la partie est ensuite supprimée.
const scoreHistory = [];
let scoreHistoryVersion = 0;
let scoreHistoryCache = null;
function touchScoreHistory(){ scoreHistoryVersion++; scoreHistoryCache = null; }
// Écrans accueil famille et administrateur : liste des parties en temps réel.
// Aucun jeton ni identifiant d'appareil n'est exposé dans cette liste.
const gamesListClients = new Set();
// Anti-répétition entre parties : historique global (en mémoire serveur) des
// questions récemment posées, par thème, toutes parties confondues. Une
// nouvelle partie évite donc aussi les questions de la partie précédente,
// tant que la réserve du thème n'est pas épuisée. Perdu au redémarrage.
const globalRecent = new Map(); // themeId -> [qid, ...] du plus ancien au plus récent
function markGlobalRecent(q) {
  if (!q || !q.qid) return;
  const theme = THEMES.find(t => t.id === q.themeId);
  const cap = theme ? (theme.id === FAMILY_THEME_ID ? poolSizeFor([theme.id]) : theme.questions.length) : 100;
  const list = (globalRecent.get(q.themeId) || []).filter(x => x !== q.qid);
  list.push(q.qid);
  while (list.length > cap) list.shift();
  globalRecent.set(q.themeId, list);
}

function id() { return crypto.randomBytes(9).toString('hex'); }
function code4() {
  const letters = 'ABCDEFGHJKMNPQRSTUVWXYZ';
  let c;
  do { c = Array.from({length: 4}, () => letters[Math.floor(Math.random() * letters.length)]).join(''); } while (games.has(c));
  return c;
}
function shuffle(a) { const x = [...a]; for (let i = x.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [x[i], x[j]] = [x[j], x[i]]; } return x; }
function cleanName(n) { return String(n || '').trim().slice(0, 24) || 'Joueur'; }
function normalizeFamilyName(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/\(\d+\)\s*$/, '').replace(/[^a-z0-9]+/g, ' ').trim();
}
function familySubjectSlug(name) {
  return normalizeFamilyName(name).replace(/\s+/g, '-') || 'joueur';
}
function familyLiveCandidates(game) {
  if (!game || game.players.size < 2) return [];
  const players = [...game.players.values()];
  const subjects = [];
  // 1) Dynamique : chaque joueur connecté est sujet et répondant de ses
  //    propres questions, sous le prénom affiché saisi à l'inscription.
  //    Alycia/Aphrodite saisis comme joueurs ne répondent pas eux-mêmes :
  //    ils relèvent uniquement des cas spéciaux ci-dessous.
  for (const player of players) {
    const normalized = normalizeFamilyName(player.name);
    if (['alycia','aphrodite','didite'].includes(normalized)) continue;
    subjects.push({
      person: { id:'joueur-' + familySubjectSlug(player.name), name:player.name, kind:'adult', relation:null },
      respondent: player, proxy:false, proxyLabel:null
    });
  }
  // 2) Cas spéciaux seulement, si le répondant par procuration est connecté.
  for (const special of FAMILY_SPECIAL_SUBJECTS) {
    const proxy = players.find(p => normalizeFamilyName(p.name) === special.proxyName);
    if (!proxy) continue; // Clara/Kevin absent : Alycia/Aphrodite non tirées
    subjects.push({ person:special, respondent:proxy, proxy:true, proxyLabel:special.proxyLabel });
  }
  const out = [];
  for (const { person, respondent, proxy, proxyLabel } of subjects) {
    if (!players.some(p => p.id !== respondent.id)) continue;
    for (const template of familyTemplatesFor(person)) {
      out.push({
        qid: 'famille-live#' + person.id + '#' + template.id,
        category: 'Questionnaire famille', themeId: FAMILY_THEME_ID, themeLabel: 'Questionnaire famille',
        question: template.question(person), choices: [], answer: -1, explanation: '', duration: null,
        live: {
          personId: person.id, subjectName: person.name, relation: person.relation || null, personKind: person.kind,
          templateId: template.id, respondentId: respondent.id, respondentName: respondent.name,
          proxy, proxyLabel,
          prompt: template.prompt(person), placeholder: template.placeholder || 'Votre réponse',
          inputMode: template.inputMode || 'text', status: 'waiting', trueAnswer: null
        }
      });
    }
  }
  return out;
}
function cleanFamilyTextAnswer(value) {
  const text = String(value || '').trim().replace(/\s+/g, ' ').slice(0, 60);
  if (!text) return null;
  return text.charAt(0).toUpperCase() + text.slice(1);
}
function formatFamilyNumber(template, value) {
  const rounded = Math.round(value * 10) / 10;
  const shown = Number.isInteger(rounded) ? String(rounded) : String(rounded).replace('.', ',');
  if (template.id === 'age') return shown + (rounded === 1 ? ' an' : ' ans');
  return template.unit ? shown + ' ' + template.unit : shown;
}
function parseFamilyNumeric(template, person, raw) {
  const text = String(raw || '').trim().toLowerCase().replace(',', '.');
  let value = null;
  if (template.id === 'taille') {
    const m = text.match(/(\d+)\s*m\s*(\d{1,2})?/);
    if (m) value = Number(m[1]) * 100 + Number(m[2] || 0);
  }
  if (value === null) {
    const m = text.match(/\d+(?:\.\d+)?/);
    if (m) value = Number(m[0]);
  }
  if (value === null || !Number.isFinite(value)) return null;
  if (template.id === 'taille' && value > 0 && value < 3) value *= 100;
  const ranges = {
    taille: person.kind === 'dog' ? [15, 110] : person.kind === 'child' ? [50, 160] : [120, 220],
    poids: person.kind === 'dog' ? [1, 90] : person.kind === 'child' ? [5, 80] : [35, 220],
    age: person.kind === 'dog' ? [0, 25] : person.kind === 'child' ? [0, 17] : [10, 110],
    pointure: [30, 55]
  };
  const range = ranges[template.id] || [0, 10000];
  if (value < range[0] || value > range[1]) return null;
  return Math.round(value * 10) / 10;
}
function buildFamilyChoices(q, rawAnswer) {
  const person = { id:q.live.personId, name:q.live.subjectName, kind:q.live.personKind || 'adult' };
  const template = FAMILY_LIVE_TEMPLATES.find(t => t.id === q.live.templateId);
  if (!person || !template) return null;
  let trueAnswer, decoys;
  if (template.kind === 'numeric') {
    const value = parseFamilyNumeric(template, person, rawAnswer);
    if (value === null) return null;
    trueAnswer = formatFamilyNumber(template, value);
    const values = [];
    for (const offset of shuffle(template.offsets || [-3,-2,2,3])) {
      const candidate = Math.round((value + offset) * 10) / 10;
      if (candidate < 0 || candidate === value || values.includes(candidate)) continue;
      if (template.id === 'age' && candidate > 110) continue;
      if (template.id === 'taille' && (candidate < 15 || candidate > 230)) continue;
      if (template.id === 'poids' && candidate <= 0) continue;
      values.push(candidate);
      if (values.length === 3) break;
    }
    let extra = 1;
    while (values.length < 3) {
      const candidate = value + extra;
      if (!values.includes(candidate)) values.push(candidate);
      extra++;
    }
    decoys = values.map(v => formatFamilyNumber(template, v));
  } else {
    trueAnswer = cleanFamilyTextAnswer(rawAnswer);
    if (!trueAnswer) return null;
    // Même casse que les fausses réponses, sinon la vraie se repère à sa majuscule.
    if (!['chanson-preferee','film-prefere','ville','surnom-enfant','chanson-honteuse','celebrite-diner'].includes(template.id))
      trueAnswer = trueAnswer.charAt(0).toLowerCase() + trueAnswer.slice(1);
    const normTrue = normalizeFamilyName(trueAnswer);
    decoys = shuffle(template.decoys || []).filter(d => {
      const nd = normalizeFamilyName(d);
      return nd && nd !== normTrue && !nd.includes(normTrue) && !normTrue.includes(nd);
    }).slice(0, 3);
    if (decoys.length < 3) return null;
  }
  const choices = shuffle([trueAnswer, ...decoys]);
  return { choices, answer: choices.indexOf(trueAnswer), trueAnswer };
}
function currentFamilyLive(game) {
  const q = game && game.questions ? game.questions[game.qIndex] : null;
  return q && q.live ? q : null;
}
// Anecdotes fixes : la personne dont parle l'anecdote (Nicolas, Suzette,
// Kevin, Clara…) est concernée exactement comme le répondant d'une question
// en direct : elle ne répond pas, n'utilise pas de joker, ne peut être ni
// bloquée ni volée sur cette question, et marque 0 point dessus. Les autres
// joueurs jouent normalement. Identification par le prénom saisi, accents,
// casse et suffixe « (2) » ignorés ; alias acceptés (Mamie Suzette).
function familyAnecdoteConcernedPlayers(game, q) {
  // Questions PHOTO famille (crèche, sonde, Alycia, maracas, Radja) :
  // réponse toute faite comme une question normale, tout le monde joue,
  // y compris Nicolas et Clara. Seules les anecdotes texte ont un concerné.
  if (!game || !q || q.image || q.themeId !== FAMILY_THEME_ID || !q.familySubject) return [];
  const aliases = new Set([q.familySubject, ...(Array.isArray(q.familySubjectAliases) ? q.familySubjectAliases : [])]
    .map(normalizeFamilyName).filter(Boolean));
  return [...game.players.values()].filter(player => aliases.has(normalizeFamilyName(player.name)));
}
function currentFamilyConcernedIds(game) {
  const q = game && game.questions ? game.questions[game.qIndex] : null;
  if (!q) return new Set();
  const ids = new Set(q.familyAnecdote && Array.isArray(q.familyAnecdote.concernedIds) ? q.familyAnecdote.concernedIds : []);
  if (q.live && q.live.respondentId) ids.add(q.live.respondentId);
  return ids;
}
function isFamilyConcerned(game, playerId) {
  return !!playerId && currentFamilyConcernedIds(game).has(playerId);
}
function familyRevealInfo(q) {
  if (q.live) return { subjectName:q.live.subjectName, relation:q.live.relation, respondentName:q.live.respondentName,
    proxy:!!q.live.proxy, proxyLabel:q.live.proxyLabel || null, trueAnswer:q.live.trueAnswer, anecdote:false };
  if (q.familyAnecdote) return { subjectName:q.familyAnecdote.subjectName, relation:null,
    respondentName:(q.familyAnecdote.concernedNames || []).join(', '), proxy:false, proxyLabel:null,
    trueAnswer:q.choices[q.answer], anecdote:true };
  return null;
}

function cleanDeviceId(v) { const d=String(v||'').trim(); return /^[A-Za-z0-9_-]{16,80}$/.test(d)?d:null; }
function uniqueDisplayName(game,name,deviceId) {
  const base=cleanName(name); const taken=new Set([...game.players.values()].filter(p=>p.deviceId!==deviceId).map(p=>p.name.toLowerCase()));
  if(!taken.has(base.toLowerCase())) return base;
  for(let i=2;;i++){ const cand=(base+' ('+i+')').slice(0,24); if(!taken.has(cand.toLowerCase())) return cand; }
}
function newPlayer(name,deviceId=null,game=null) {
  return { id: id(), token: id(), deviceId: cleanDeviceId(deviceId), name: game?uniqueDisplayName(game,name,cleanDeviceId(deviceId)):cleanName(name), score: 0, connected: false, lastSeenAt: Date.now(),
    jokers: freshJokers(), clients: new Set(),
    // Comptabilité de soirée (cumul des manches terminées, même code/lien)
    eveningTotal: 0, eveningThemePoints: {}, roundsPlayed: 0, roundThemePoints: {} };
}
function makeGame(hostName, opts = {}) {
  const host = newPlayer(hostName, opts.deviceId);
  const duration = [10, 20, 30].includes(opts.duration) ? opts.duration : 30;
  const themes = cleanThemes(opts.themes);
  const count = Math.max(1, Math.min(poolSizeFor(themes), opts.count || 20));
  const game = { code: code4(), hostId: host.id, players: new Map([[host.id, host]]),
    adminCreated: !!opts.adminCreated, createdAt: Date.now(),
    phase: 'lobby', qIndex: -1, questions: [], duration, count, themes,
    answers: new Map(), blockedNow: new Set(), blockedBy: new Map(), blockChallenges: new Map(),
    // Vols de points de la question en cours, dans l'ordre d'arrivée.
    // SECRET : jamais exposés dans publicState avant la révélation.
    steals: [],
    doubleNow: new Set(), fiftyHidden: new Map(), startedAt: 0, endsAt: 0, currentDuration: duration, timer: null, revealTimer: null, lastReveal: null, notice: null,
    history: [], roundRecap: [], roundPlayerIds: new Set(), roundThemes: [], roundRecorded: false, prize: null,
    seenQids: new Set(), lastRoundQids: new Set(), currentRoundQids: new Set(), familyLiveRotation: 0, lastActivityAt: Date.now() };
  games.set(game.code, game);
  return { game, player: host };
}
function removePlayer(game,player) {
  if(!player || player.id===game.hostId) return false;
  for(const res of player.clients){try{res.end()}catch(_){}} player.clients.clear();
  game.players.delete(player.id); game.answers.delete(player.id); game.doubleNow.delete(player.id);
  game.fiftyHidden.delete(player.id); game.blockedNow.delete(player.id); game.blockedBy.delete(player.id);
  const ch=game.blockChallenges.get(player.id); if(ch){clearTimeout(ch.timer);game.blockChallenges.delete(player.id);}
  for(const [tid,by] of [...game.blockedBy.entries()]) if(by===player.id){game.blockedBy.delete(tid);}
  game.steals=(game.steals||[]).filter(st=>st.thiefId!==player.id&&st.targetId!==player.id);
  game.roundPlayerIds.delete(player.id);
  if (game.prize) {
    game.prize.winnerIds = game.prize.winnerIds.filter(pid => pid !== player.id);
    game.prize.solvedIds = game.prize.solvedIds.filter(pid => pid !== player.id);
    if (!game.prize.winnerIds.length) game.prize = null;
  }
  return true;
}
function cleanupLobby(game) {
  if(game.phase!=='lobby') return 0; let removed=0; const now=Date.now();
  for(const p of [...game.players.values()]) {
    if(p.id!==game.hostId && !p.connected && p.clients.size===0 && now-(p.lastSeenAt||0)>120000) {
      if(removePlayer(game,p)) removed++;
    }
  }
  if(removed) broadcast(game);
  return removed;
}
setInterval(()=>{for(const g of games.values()) cleanupLobby(g);},30000).unref?.();
function leaderboard(game) {
  return [...game.players.values()].map(p => ({ id: p.id, name: p.name, score: p.score, connected: p.connected, isHost: p.id === game.hostId }))
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
}
function gameSummary(game) {
  const host = game.players.get(game.hostId);
  const status = game.phase === 'lobby' ? 'waiting' : game.phase === 'finished' ? 'finished' : 'playing';
  const waitingQ = game.phase === 'family-waiting' ? currentFamilyLive(game) : null;
  return {
    code: game.code, phase: game.phase, status,
    adminCreated: !!game.adminCreated,
    hostName: host ? host.name : null,
    playerCount: game.players.size,
    // En attente : ordre d'inscription (administrateur d'abord).
    // En cours/terminée : classement par points.
    players: status === 'waiting'
      ? [...game.players.values()].map(p => ({ id: p.id, name: p.name, score: p.score, connected: p.connected, isHost: p.id === game.hostId }))
      : leaderboard(game),
    themes: THEMES.filter(t => game.themes.includes(t.id)).map(t => ({ id: t.id, label: t.label, icon: t.icon })),
    count: game.count, duration: game.duration,
    currentQuestion: status === 'playing' ? game.qIndex + 1 : null,
    totalQuestions: game.questions.length || game.count,
    joinable: game.phase === 'lobby' && game.players.size < 30,
    full: game.players.size >= 30,
    createdAt: game.createdAt || game.lastActivityAt || null,
    lastActivityAt: game.lastActivityAt || null,
    eveningRounds: game.history.length,
    // Questionnaire famille : l'administrateur (et la liste) voient qui doit
    // donner la vraie réponse, sans jamais voir cette réponse avant validation.
    familyWaiting: waitingQ ? {
      questionNumber: game.qIndex + 1, totalQuestions: game.questions.length,
      question: waitingQ.question, subjectName: waitingQ.live.subjectName,
      relation: waitingQ.live.relation, respondentName: waitingQ.live.respondentName,
      proxy: !!waitingQ.live.proxy, proxyLabel: waitingQ.live.proxyLabel || null
    } : null,
    podium: game.phase === 'finished' ? leaderboard(game) : null,
    // Lot : statut seulement (aucun libellé/photo) pour que le tableau
    // administrateur sache qu'un choix est en attente.
    prize: game.phase === 'finished' && game.prize ? {
      winnerNames: game.prize.winnerIds.map(pid => (game.players.get(pid) || {}).name).filter(Boolean),
      waitingChoice: !game.prize.chosenId, chosen: !!game.prize.chosenId } : null,
    recapCount: game.phase === 'finished' ? (((game.history[game.history.length-1]||{}).recap || game.roundRecap || []).length) : 0
  };
}
function scoreHistoryState(full=false) {
  if (!full && scoreHistoryCache) return scoreHistoryCache;
  // Cumul soirée toutes parties confondues, regroupé par prénom
  // (accents/casse ignorés, suffixe « (2) » conservé comme joueur distinct
  // seulement s'il fait partie du prénom affiché normalisé).
  const byName = new Map();
  for (const entry of scoreHistory) {
    for (const r of entry.rankings) {
      const key = String(r.name || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() || 'joueur';
      const cur = byName.get(key) || { name: r.name, total: 0, roundsPlayed: 0, games: new Set() };
      cur.name = r.name; cur.total += r.score || 0; cur.roundsPlayed += 1; cur.games.add(entry.code);
      byName.set(key, cur);
    }
  }
  const totalsByName = [...byName.values()]
    .map(x => ({ name: x.name, total: x.total, roundsPlayed: x.roundsPlayed, gamesPlayed: x.games.size }))
    .sort((a,b) => b.total - a.total || a.name.localeCompare(b.name));
  // Palmarès : gagnant(s) de chaque manche terminée.
  const winnersByRound = scoreHistory.map(entry => {
    const best = entry.rankings.length ? Math.max(...entry.rankings.map(r => r.score || 0)) : 0;
    return { code: entry.code, number: entry.number, finishedAt: entry.finishedAt,
      winnerNames: entry.rankings.filter(r => (r.score || 0) === best).map(r => r.name),
      winningScore: best };
  });
  // Super gagnant : total de points toutes manches et toutes parties.
  const superWinner = totalsByName.length ? {
    names: totalsByName.filter(x => x.total === totalsByName[0].total).map(x => x.name),
    total: totalsByName[0].total,
    roundsPlayed: totalsByName[0].roundsPlayed
  } : null;
  // Meilleur par catégorie/thème sur toute la soirée, par prénom.
  const byTheme = new Map();
  for (const entry of scoreHistory) {
    for (const r of entry.rankings) {
      for (const [themeId, pts] of Object.entries(r.themePoints || {})) {
        if (!byTheme.has(themeId)) byTheme.set(themeId, new Map());
        const key = String(r.name || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
          .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() || 'joueur';
        const cur = byTheme.get(themeId).get(key) || { name: r.name, points: 0 };
        cur.name = r.name; cur.points += pts || 0;
        byTheme.get(themeId).set(key, cur);
      }
    }
  }
  const bestByCategory = [...byTheme.entries()].map(([themeId, names]) => {
    const theme = THEMES.find(t => t.id === themeId) || { id: themeId, label: themeId, icon: '❓' };
    const rankings = [...names.values()].sort((a,b) => b.points - a.points || a.name.localeCompare(b.name));
    return { id: theme.id, label: theme.label, icon: theme.icon, rankings,
      bestNames: rankings.length ? rankings.filter(x => x.points === rankings[0].points).map(x => x.name) : [],
      bestPoints: rankings.length ? rankings[0].points : 0 };
  }).sort((a,b) => a.label.localeCompare(b.label));
  const state = {
    version: scoreHistoryVersion,
    // Temps réel : métadonnées seulement. Les récaps détaillés (questions,
    // explications, réponses) pèsent des centaines de Ko après quelques
    // manches ; ils sont chargés une fois via GET /api/history, jamais
    // renvoyés à chaque réponse/joker sur le SSE.
    entries: [...scoreHistory].reverse().map(e => full ? e : { ...e, recap: undefined, recapCount: (e.recap||[]).length }),
    totalsByName, winnersByRound, superWinner, bestByCategory,
    persistence: 'memory-only'
  };
  if (!full) scoreHistoryCache = state;
  return state;
}

function cleanHistoryText(v, max=500) { return String(v == null ? '' : v).slice(0, max); }
function sanitizeScoreHistoryEntries(raw) {
  if (!Array.isArray(raw)) return null;
  const entries = [];
  for (const e of raw.slice(0, 200)) {
    if (!e || typeof e !== 'object') continue;
    const code = String(e.code || '').toUpperCase();
    if (!/^[A-Z]{4}$/.test(code)) continue;
    const rankings = (Array.isArray(e.rankings) ? e.rankings : []).slice(0, 30)
      .filter(r => r && cleanHistoryText(r.name, 24).trim())
      .map(r => ({
        name: cleanHistoryText(r.name, 24),
        score: Math.max(0, Math.min(1000000, Math.round(Number(r.score) || 0))),
        themePoints: Object.fromEntries(Object.entries(r.themePoints || {}).slice(0, 20)
          .map(([k,v]) => [cleanHistoryText(k, 40), Math.max(-1000000, Math.min(1000000, Math.round(Number(v) || 0)))]))
      }));
    if (!rankings.length) continue;
    const recap = (Array.isArray(e.recap) ? e.recap : []).slice(0, 200).map(q => ({
      number: Math.max(1, Math.min(500, Math.round(Number(q && q.number) || 1))),
      category: cleanHistoryText(q && q.category, 80), themeId: cleanHistoryText(q && q.themeId, 40),
      themeLabel: cleanHistoryText(q && q.themeLabel, 80), question: cleanHistoryText(q && q.question, 1000),
      choices: (Array.isArray(q && q.choices) ? q.choices : []).slice(0, 8).map(c => cleanHistoryText(c, 300)),
      answer: Math.max(0, Math.min(7, Math.round(Number(q && q.answer) || 0))),
      answerText: cleanHistoryText(q && q.answerText, 300),
      explanation: cleanHistoryText(q && q.explanation, 2000),
      image: q && /^[A-Za-z0-9._-]+\.jpe?g$/i.test(String(q.image || '')) ? String(q.image) : null,
      imageUrl: q && /^[A-Za-z0-9._-]+\.jpe?g$/i.test(String(q.image || '')) ? '/questions/' + encodeURIComponent(String(q.image)) + '?v=3' : null,
      imageAlt: q && q.imageAlt ? cleanHistoryText(q.imageAlt, 200) : null,
      detail: q && q.detail ? cleanHistoryText(q.detail, 4000) : null,
      source: q && q.source && /^https:\/\//.test(String(q.source.url || ''))
        ? { label: cleanHistoryText(q.source.label, 120), url: cleanHistoryText(q.source.url, 500) } : null,
      steals: (Array.isArray(q && q.steals) ? q.steals : []).slice(0, 30).map(st => ({
        thiefName: cleanHistoryText(st && st.thiefName, 24), targetName: cleanHistoryText(st && st.targetName, 24),
        amount: Math.max(0, Math.round(Number(st && st.amount) || 0)), success: !!(st && st.success) })),
      family: q && q.family ? {
        subjectName: cleanHistoryText(q.family.subjectName, 40), relation: q.family.relation ? cleanHistoryText(q.family.relation, 120) : null,
        respondentName: cleanHistoryText(q.family.respondentName, 24), proxy: !!q.family.proxy,
        proxyLabel: q.family.proxyLabel ? cleanHistoryText(q.family.proxyLabel, 80) : null,
        trueAnswer: cleanHistoryText(q.family.trueAnswer, 200), anecdote: !!q.family.anecdote } : null,
      results: (Array.isArray(q && q.results) ? q.results : []).slice(0, 30).map(r => ({
        name: cleanHistoryText(r && r.name, 24), choice: r && r.choice === null ? null : Math.max(0, Math.min(7, Math.round(Number(r && r.choice) || 0))),
        choiceText: r && r.choiceText ? cleanHistoryText(r.choiceText, 300) : null,
        correct: !!(r && r.correct), gained: Math.round(Number(r && r.gained) || 0),
        baseGained: Math.round(Number(r && r.baseGained) || 0),
        stolenAmount: Math.round(Number(r && r.stolenAmount) || 0), lootAmount: Math.round(Number(r && r.lootAmount) || 0),
        blocked: !!(r && r.blocked), blockedByName: r && r.blockedByName ? cleanHistoryText(r.blockedByName, 24) : null,
        doubled: !!(r && r.doubled), familyRespondent: !!(r && r.familyRespondent), familyAnecdoteConcerned: !!(r && r.familyAnecdoteConcerned) }))
    }));
    const finishedAt = Number(e.finishedAt) > 0 ? Number(e.finishedAt) : Date.now();
    entries.push({
      id: code + '-' + Math.max(1, Math.round(Number(e.number) || 1)) + '-' + finishedAt,
      code, number: Math.max(1, Math.min(500, Math.round(Number(e.number) || 1))), finishedAt,
      themes: (Array.isArray(e.themes) ? e.themes : []).slice(0, 20).map(t => ({
        id: cleanHistoryText(t && t.id, 40), label: cleanHistoryText(t && t.label, 80), icon: cleanHistoryText(t && t.icon, 8) || '❓' })),
      count: Math.max(0, Math.min(500, Math.round(Number(e.count) || recap.length))),
      players: rankings.map(r => r.name), rankings, recap
    });
  }
  entries.sort((a,b) => a.finishedAt - b.finishedAt);
  return entries;
}
function restoreScoreHistory(rawEntries) {
  const entries = sanitizeScoreHistoryEntries(rawEntries);
  if (!entries) return null;
  scoreHistory.length = 0;
  scoreHistory.push(...entries);
  touchScoreHistory();
  // Resynchroniser les parties encore présentes sur le serveur.
  for (const g of games.values()) {
    g.history = entries.filter(e => e.code === g.code);
    for (const p of g.players.values()) {
      p.eveningTotal = 0; p.eveningThemePoints = {}; p.roundsPlayed = 0;
      for (const entry of g.history) {
        const r = entry.rankings.find(x => x.name === p.name);
        if (!r) continue;
        p.eveningTotal += r.score || 0; p.roundsPlayed += 1;
        for (const [tid, pts] of Object.entries(r.themePoints || {}))
          p.eveningThemePoints[tid] = (p.eveningThemePoints[tid] || 0) + pts;
      }
    }
    broadcast(g);
  }
  broadcastGamesList(true);
  return entries;
}
function gamesListState() {
  const order = { waiting: 0, playing: 1, finished: 2 };
  return {
    games: [...games.values()].map(gameSummary)
      .sort((a, b) => order[a.status] - order[b.status] || (b.createdAt || 0) - (a.createdAt || 0)),
    availableThemes: THEME_META,
    scoreHistory: scoreHistoryState(),
    serverNow: Date.now()
  };
}
let gamesListTimer = null;
function broadcastGamesList(force=false) {
  if (!gamesListClients.size) return;
  const send = () => { gamesListTimer = null;
    if (!gamesListClients.size) return;
    const data = `data: ${JSON.stringify(gamesListState())}\n\n`;
    for (const res of [...gamesListClients]) {
      try { res.write(data); } catch (_) { gamesListClients.delete(res); }
    } };
  // Pendant une question, réponses et jokers ne changent presque rien à la
  // liste : on regroupe ces mises à jour (750 ms) au lieu de renvoyer toute
  // la liste à chaque clic. Les changements structurels forcent l'envoi.
  if (force) { if (gamesListTimer) clearTimeout(gamesListTimer); send(); }
  else if (!gamesListTimer) gamesListTimer = setTimeout(send, 750);
}
function eveningState(game) {
  const players = [...game.players.values()];
  const totals = players.map(p => ({ id: p.id, name: p.name, total: p.eveningTotal, roundsPlayed: p.roundsPlayed, isHost: p.id === game.hostId }))
    .sort((a,b) => b.total-a.total || a.name.localeCompare(b.name));
  const playedThemeIds = [...new Set(game.history.flatMap(h => h.themes.map(t => t.id)))];
  const categories = playedThemeIds.map(tid => {
    const t = THEMES.find(x => x.id === tid) || { id: tid, label: tid, icon: '❓' };
    return { id: t.id, label: t.label, icon: t.icon,
      rankings: players.map(p => ({ id: p.id, name: p.name, points: p.eveningThemePoints[tid] || 0 }))
        .sort((a,b) => b.points-a.points || a.name.localeCompare(b.name)) };
  });
  return { rounds: game.history.map(r => ({ ...r, recap: undefined, recapCount: (r.recap||[]).length })), totals, categories };
}
function recordRound(game) {
  if (game.roundRecorded) return;
  game.roundRecorded = true;
  const rankings = [...game.players.values()]
    .filter(p => game.roundPlayerIds.has(p.id))
    .map(p => ({ id: p.id, name: p.name, score: p.score, themePoints: { ...p.roundThemePoints } }))
    .sort((a,b) => b.score-a.score || a.name.localeCompare(b.name));
  for (const p of game.players.values()) {
    if (!game.roundPlayerIds.has(p.id)) continue;
    p.eveningTotal += p.score;
    p.roundsPlayed += 1;
    for (const [tid, pts] of Object.entries(p.roundThemePoints)) p.eveningThemePoints[tid] = (p.eveningThemePoints[tid] || 0) + pts;
  }
  const roundNumber = game.history.length + 1;
  const finishedAt = Date.now();
  const entry = { id: game.code + '-' + roundNumber + '-' + finishedAt, code: game.code,
    number: roundNumber, finishedAt, themes: game.roundThemes, count: game.questions.length,
    players: rankings.map(p => p.name), rankings, recap: [...(game.roundRecap || [])] };
  game.history.push(entry);
  scoreHistory.push(entry);
  touchScoreHistory();
  // Lot mystère : le ou les gagnants ex æquo de CETTE manche, et eux seuls.
  const bestScore = rankings.length ? rankings[0].score : null;
  game.prize = rankings.length ? {
    round: roundNumber,
    winnerIds: rankings.filter(p => p.score === bestScore).map(p => p.id),
    solvedIds: [], chosenId: null, chosenAt: null
  } : null;
}
function publicBlockChallenge(game, me) {
  const ch = game.blockChallenges.get(me.id);
  if (!ch) return null;
  const ready = ch.status === 'pending' && Date.now() >= ch.availableAt;
  return { status: ready ? 'pending' : ch.status, availableAt: ch.availableAt,
    question: ready ? ch.question : null, attemptsLeft: ch.attempted ? 0 : 1 };
}
function clearBlockChallenges(game) {
  for (const ch of game.blockChallenges.values()) clearTimeout(ch.timer);
  game.blockChallenges = new Map();
  game.blockedNow = new Set(); game.blockedBy = new Map();
}
function publicState(game, me) {
  const q = ['question','reveal','family-waiting'].includes(game.phase) ? game.questions[game.qIndex] : null;
  const state = {
    code: game.code, phase: game.phase, hostId: game.hostId, duration: game.duration, questionDuration: game.currentDuration || game.duration, count: game.count,
    themes: game.themes, availableThemes: game.phase === 'lobby' ? THEME_META : [],
    totalQuestions: game.questions.length || game.count,
    qIndex: game.qIndex, players: leaderboard(game),
    me: me ? { id: me.id, name: me.name, score: me.score, isHost: me.id === game.hostId, jokers: me.jokers,
      answered: game.answers.has(me.id), blocked: game.blockedNow.has(me.id),
      blockedByName: game.blockedBy.has(me.id) ? (game.players.get(game.blockedBy.get(me.id)) || {}).name || null : null,
      blockChallenge: publicBlockChallenge(game, me),
      // Le voleur, et lui seul, voit sa cible secrète de la question en cours.
      stealTargetName: (() => { const st = (game.steals || []).find(x => x.thiefId === me.id);
        return st ? (game.players.get(st.targetId) || {}).name || null : null; })(),
      doubleActive: game.doubleNow.has(me.id), fiftyHidden: game.fiftyHidden.get(me.id) || [],
      familyRespondent: !!(q && q.live && q.live.respondentId === me.id),
      familyConcerned: isFamilyConcerned(game, me.id),
      familyAnecdoteConcerned: !!(q && q.familyAnecdote && q.familyAnecdote.concernedIds.includes(me.id)),
      // Lot mystère : présent uniquement dans l'état du/des gagnant(s).
      prize: prizeStateFor(game, me),
      adminPrize: adminPrizeStateFor(game, me) } : null,
    notice: game.notice || null,
    // Palmarès seulement là où il est affiché (lobby/podium). Pendant une
    // question, une révélation ou une attente famille, l'état reste léger
    // quel que soit le nombre de manches déjà jouées dans la soirée.
    evening: ['lobby','finished'].includes(game.phase) ? eveningState(game) : null,
    scoreHistory: ['lobby','finished'].includes(game.phase) ? scoreHistoryState() : { version: scoreHistoryVersion, entries: [] },
    currentRound: game.history.length + 1,
    blockedIds: [...game.blockedNow],
    blockedDetails: [...game.blockChallenges.entries()].map(([targetId, ch]) => ({
      targetId, targetName: (game.players.get(targetId) || {}).name || 'Joueur',
      blockerId: ch.blockerId, blockerName: (game.players.get(ch.blockerId) || {}).name || 'Joueur',
      status: ch.status })),
    // Fenêtre du joker Bloquer : 10 premières secondes de la question
    // (ou toute la question si elle dure moins ; Vrai ou faux dure 12 s, fenêtre 10 s).
    blockWindowSeconds: game.phase === 'question' ? Math.min(10, game.currentDuration || game.duration) : null,
    blockDeadline: game.phase === 'question' ? game.startedAt + Math.min(10, game.currentDuration || game.duration) * 1000 : null,
    answeredIds: [...game.answers.keys()],
    endsAt: game.phase === 'question' ? game.endsAt : null,
    serverNow: Date.now(),
    question: q ? { category: q.category, themeId: q.themeId, themeLabel: q.themeLabel, question: q.question, choices: q.choices,
      live: q.live ? { subjectName: q.live.subjectName, relation: q.live.relation,
        respondentId: q.live.respondentId, respondentName: q.live.respondentName,
        proxy: !!q.live.proxy, proxyLabel: q.live.proxyLabel || null, status: q.live.status,
        prompt: q.live.prompt, placeholder: q.live.placeholder, inputMode: q.live.inputMode,
        isRespondent: !!(me && me.id === q.live.respondentId) } : null,
      familyAnecdote: q.familyAnecdote ? { subjectName:q.familyAnecdote.subjectName,
        concernedIds:[...q.familyAnecdote.concernedIds], concernedNames:[...q.familyAnecdote.concernedNames],
        isConcerned: !!(me && q.familyAnecdote.concernedIds.includes(me.id)) } : null,
      // Blind test : notes synthétisées (domaine public) et/ou fichier audio personnel.
      // Jamais la bonne réponse ni l'explication avant la révélation.
      notes: q.notes || null, tempo: q.tempo || null, audio: q.audio || null,
      image: q.image || null, imageUrl: q.image ? '/questions/' + encodeURIComponent(path.basename(String(q.image))) + '?v=3' : null, imageAlt: q.imageAlt || null } : null,
    recapCount: game.phase === 'finished' ? (((game.history[game.history.length-1]||{}).recap || game.roundRecap || []).length) : 0,
    reveal: game.phase === 'reveal' || game.phase === 'finished' ? game.lastReveal : null
  };
  return state;
}
function sendEvent(player, game) {
  const data = `data: ${JSON.stringify(publicState(game, player))}\n\n`;
  for (const res of player.clients) { try { res.write(data); } catch (_) {} }
}
function broadcast(game, forceList=false) {
  game.lastActivityAt = Date.now();
  for (const p of game.players.values()) sendEvent(p, game);
  broadcastGamesList(forceList);
}
function deleteGame(game) {
  clearTimeout(game.timer); clearTimeout(game.revealTimer);
  clearBlockChallenges(game);
  for (const p of game.players.values()) {
    for (const res of p.clients) { try { res.end(); } catch (_) {} }
    p.clients.clear(); p.connected = false;
  }
  games.delete(game.code);
  broadcastGamesList(true);
}
function expireGames(){const now=Date.now();let changed=false;for(const [code,g] of [...games.entries()]){
  const anyConnected=[...g.players.values()].some(p=>p.connected||p.clients.size);
  if(!anyConnected && now-(g.lastActivityAt||0)>6*60*60*1000){clearTimeout(g.timer);clearTimeout(g.revealTimer);clearBlockChallenges(g);games.delete(code);changed=true;}
} if(changed) broadcastGamesList(true);}
setInterval(expireGames,10*60*1000).unref?.();

function prepareQuestions(game) {
  // Anti-répétition entre manches et entre parties : pour chaque thème, on
  // trie la réserve en paliers, du moins récemment vu au plus récemment vu :
  //  1. jamais posé dans cette partie ni récemment sur le serveur ;
  //  2. jamais posé dans cette partie (mais vu dans une autre partie) ;
  //  3. déjà posé dans cette partie, mais pas à la manche précédente ;
  //  4. posé à la manche précédente (en dernier recours seulement).
  // Tant que la réserve d'un thème n'est pas épuisée, une manche ne répète
  // donc aucune question déjà posée dans la soirée ; réserve épuisée, on
  // réutilise les plus anciennes en évitant au moins la dernière manche.
  game.lastRoundQids = game.currentRoundQids;
  game.currentRoundQids = new Set();
  const tier = q => {
    const inGame = game.seenQids.has(q.qid);
    if (!inGame && !(globalRecent.get(q.themeId) || []).includes(q.qid)) return 1;
    if (!inGame) return 2;
    return game.lastRoundQids.has(q.qid) ? 4 : 3;
  };
  // Mélange équilibré : on pioche à tour de rôle dans chaque thème choisi,
  // pour qu'une partie "tous thèmes" ne soit pas dominée par un seul thème.
  const decks = THEMES.filter(t => game.themes.includes(t.id)).map(t => {
    if (t.id !== FAMILY_THEME_ID) return shuffle(t.questions).sort((a, b) => tier(a) - tier(b));
    // Questionnaire famille : les anecdotes/photo fixes ne doivent pas être noyées
    // par les nombreuses questions en direct. Rythme : 1 anecdote, 2 direct,
    // et les questions en direct tournent entre les personnes présentes.
    const fixedShuffled = shuffle(t.questions)
      // Une anecdote dont tous les joueurs présents sont la personne
      // concernée n'aurait aucun joueur pour répondre : on ne la tire pas.
      .filter(q => familyAnecdoteConcernedPlayers(game, q).length < game.players.size);
    // À palier anti-répétition égal, une anecdote par personne d'abord
    // (Nicolas, Suzette, Kevin, Clara), puis les suivantes (2e Nicolas,
    // photos crèche, instrument et Alycia) : chacun a son anecdote avant qu'un sujet revienne.
    const seenFixedSubjects = new Set();
    const fixedSubjectRank = new Map(fixedShuffled.map(q => {
      const subject = q.familySubject ? normalizeFamilyName(q.familySubject) : '';
      const rank = subject && seenFixedSubjects.has(subject) ? 1 : 0;
      if (subject) seenFixedSubjects.add(subject);
      return [q.qid, rank];
    }));
    const fixed = fixedShuffled.sort((a, b) =>
      tier(a) - tier(b) || fixedSubjectRank.get(a.qid) - fixedSubjectRank.get(b.qid));
    // Répartition strictement égale des questions DIRECTES entre les joueurs
    // concernés présents, comptés par répondant : Clara répondant aussi pour
    // Alycia, ou Kevin pour Aphrodite, ne reçoit pas une part double.
    // L'ordre est tournant (un tour complet avant qu'un répondant revienne),
    // donc tout préfixe du paquet a des compteurs qui diffèrent d'au plus 1 :
    // 10 questions directes et 5 répondants = exactement 2 chacun.
    // Le point de départ tourne d'une manche à l'autre pour le reste éventuel.
    // Les anecdotes fixes restent séparées et ne comptent pas dans ce partage.
    const byRespondent = new Map();
    for (const q of familyLiveCandidates(game)) {
      if (!byRespondent.has(q.live.respondentId)) byRespondent.set(q.live.respondentId, []);
      byRespondent.get(q.live.respondentId).push(q);
    }
    const playerOrder = new Map([...game.players.keys()].map((pid, i) => [pid, i]));
    const respondentIds = [...byRespondent.keys()]
      .sort((a, b) => (playerOrder.get(a) ?? 999) - (playerOrder.get(b) ?? 999));
    const rotation = respondentIds.length
      ? ((game.familyLiveRotation || 0) % respondentIds.length + respondentIds.length) % respondentIds.length : 0;
    const orderedRespondents = respondentIds.slice(rotation).concat(respondentIds.slice(0, rotation));
    const respondentDecks = orderedRespondents.map(rid => {
      // Dans la part d'un répondant, alterner ses sujets (lui-même puis la
      // personne pour qui il répond, par exemple Clara puis Alycia).
      const bySubject = new Map();
      for (const q of byRespondent.get(rid)) {
        if (!bySubject.has(q.live.personId)) bySubject.set(q.live.personId, []);
        bySubject.get(q.live.personId).push(q);
      }
      const subjectDecks = [...bySubject.values()].map(deck =>
        shuffle(deck).sort((a, b) => tier(a) - tier(b)));
      const deck = [];
      for (let round = 0; subjectDecks.some(d => d.length > round); round++)
        for (const subjectDeck of subjectDecks) if (subjectDeck[round]) deck.push(subjectDeck[round]);
      return deck;
    });
    const live = [];
    for (let round = 0; respondentDecks.some(d => d.length > round); round++)
      for (const deck of respondentDecks) if (deck[round]) live.push(deck[round]);
    const merged = [];
    let fi = 0, li = 0;
    while (fi < fixed.length || li < live.length) {
      if (fi < fixed.length) merged.push(fixed[fi++]);
      for (let k = 0; k < 2 && li < live.length; k++) merged.push(live[li++]);
      if (fi >= fixed.length) while (li < live.length) merged.push(live[li++]);
    }
    // Pas de tri global par palier ici : il casserait le partage égal et
    // l'ordre tournant. L'anti-répétition est déjà appliquée dans chaque
    // paquet (anecdotes, et sujets de chaque répondant).
    return merged;
  });
  const picked = [];
  let round = 0;
  while (picked.length < game.count && decks.some(d => d.length > round)) {
    for (const deck of shuffle(decks)) {
      if (picked.length >= game.count) break;
      if (deck[round]) picked.push(deck[round]);
    }
    round++;
  }
  // Mélange général, mais les questions directes gardent entre elles leur
  // ordre tournant : chacun est concerné à tour de rôle, jamais deux fois
  // de suite tant que tous les répondants présents n'ont pas eu leur tour.
  const orderedLive = picked.filter(q => q.live);
  const livePickedCount = orderedLive.length;
  if (livePickedCount) game.familyLiveRotation = (game.familyLiveRotation || 0) + livePickedCount;
  let liveCursor = 0;
  const orderedPicked = shuffle(picked).map(q => q.live ? orderedLive[liveCursor++] : q);
  game.questions = orderedPicked.map(q => {
    if (q.live) return { qid:q.qid, category:q.category, themeId:q.themeId, themeLabel:q.themeLabel,
      question:q.question, choices:[], answer:-1, explanation:'', detail:null, source:null,
      notes:null, tempo:null, duration:null, audio:null, live:{ ...q.live, status:'waiting', trueAnswer:null } };
    const order = shuffle(q.choices.map((_, i) => i));
    const concerned = familyAnecdoteConcernedPlayers(game, q);
    return { qid: q.qid, category: q.category, themeId: q.themeId, themeLabel: q.themeLabel, question: q.question,
      choices: order.map(i => q.choices[i]), answer: order.indexOf(q.answer), explanation: q.explanation,
      detail: q.detail || null, source: (q.source && /^https:\/\//.test(q.source.url||'')) ? { label: String(q.source.label||'Source'), url: String(q.source.url) } : null,
      notes: q.notes || null, tempo: q.tempo || null, duration: q.duration || null,
      image: q.image ? path.basename(String(q.image)) : null,
      imageAlt: q.imageAlt ? String(q.imageAlt).slice(0, 200) : null,
      audio: q.audio ? path.basename(String(q.audio)) : null, live: null,
      familyAnecdote: (q.familySubject && !q.image) ? { subjectName:String(q.familySubject),
        concernedIds:concerned.map(p => p.id), concernedNames:concerned.map(p => p.name) } : null };
  });
}
function beginTimedQuestion(game) {
  clearTimeout(game.timer); clearTimeout(game.revealTimer);
  const q = game.questions[game.qIndex];
  game.phase = 'question';
  game.currentDuration = q && q.duration ? q.duration : game.duration;
  game.startedAt = Date.now(); game.endsAt = game.startedAt + game.currentDuration * 1000;
  game.timer = setTimeout(() => reveal(game), game.currentDuration * 1000 + 250);
  broadcast(game, true);
}
function startQuestion(game) {
  clearTimeout(game.timer); clearTimeout(game.revealTimer);
  game.answers = new Map(); game.doubleNow = new Set(); game.fiftyHidden = new Map(); game.steals = [];
  // Le blocage ne vaut que pour la question en cours : rien ne se reporte.
  clearBlockChallenges(game);
  const q = game.questions[game.qIndex];
  if (q && q.qid) { game.seenQids.add(q.qid); game.currentRoundQids.add(q.qid); markGlobalRecent(q); }
  game.currentDuration = q && q.duration ? q.duration : game.duration;
  if (q && q.live && q.live.status === 'waiting') {
    // Famille en direct : tout le monde est bloqué en attente, sans minuteur,
    // tant que la personne concernée n'a pas validé sa vraie réponse.
    game.phase = 'family-waiting';
    game.startedAt = 0; game.endsAt = 0;
    broadcast(game, true);
    return;
  }
  beginTimedQuestion(game);
}
function skipFamilyQuestion(game, reason) {
  if (game.phase !== 'family-waiting') return false;
  const q = currentFamilyLive(game);
  if (!q) return false;
  q.live.status = 'skipped';
  game.notice = reason || ('⏭️ Question famille sautée : ' + q.live.respondentName + ' ne peut pas donner la vraie réponse.');
  if (game.qIndex + 1 >= game.questions.length) {
    recordRound(game);
    game.phase = 'finished';
    broadcast(game, true);
    return true;
  }
  game.qIndex++;
  startQuestion(game);
  return true;
}
function maybeEarlyReveal(game) {
  if (game.phase !== 'question') return;
  // Un joueur bloqué qui peut encore se débloquer retient la révélation
  // anticipée ; s'il a raté sa mini-question, il ne la retient plus.
  const waitingUnlock = [...game.blockChallenges.values()].some(ch => ch.status === 'photo' || ch.status === 'pending');
  if (waitingUnlock) return;
  const concernedIds = currentFamilyConcernedIds(game);
  const active = [...game.players.values()].filter(p => !game.blockedNow.has(p.id) && !concernedIds.has(p.id));
  if (active.length && active.every(p => game.answers.has(p.id))) reveal(game);
  // Plus aucun joueur éligible (par exemple les autres ont été retirés et
  // seule la personne concernée par l'anecdote reste) : révélation immédiate.
  else if (!active.length && concernedIds.size) reveal(game);
}
function reveal(game) {
  if (game.phase !== 'question') return;
  clearTimeout(game.timer);
  for (const ch of game.blockChallenges.values()) clearTimeout(ch.timer);
  const q = game.questions[game.qIndex];
  // 1) Points de base de chacun sur cette question (rapidité, doubler inclus).
  const base = new Map();
  for (const p of game.players.values()) {
    const a = game.answers.get(p.id);
    let gained = 0;
    if (!isFamilyConcerned(game, p.id) && a && a.choice === q.answer) {
      const ratio = Math.max(0, Math.min(1, 1 - (a.at - game.startedAt) / ((game.currentDuration || game.duration) * 1000)));
      gained = Math.round(500 + 500 * ratio);
      if (game.doubleNow.has(p.id)) gained *= 2;
    }
    base.set(p.id, gained);
  }
  // 2) Joker Voleur, révélé seulement maintenant : les points de base de la
  // cible sont transférés au voleur, en plus de ses propres points. Si
  // plusieurs voleurs visent la même cible, le premier arrivé rafle tout,
  // les suivants repartent bredouilles (vol de 0, révélé aussi). Cible à
  // 0 point (mauvaise réponse, pas de réponse, bloquée) = vol de 0.
  const stolenFrom = new Map(); // targetId -> { thiefId, amount }
  const stolenBy = new Map();   // thiefId -> { targetId, amount }
  const steals = [];
  for (const st of game.steals || []) {
    const thief = game.players.get(st.thiefId);
    const target = game.players.get(st.targetId);
    if (!thief || !target) continue;
    let amount = 0, reason = null;
    if (stolenFrom.has(st.targetId)) reason = 'already-stolen';
    else {
      amount = base.get(st.targetId) || 0;
      stolenFrom.set(st.targetId, { thiefId: st.thiefId, amount });
      stolenBy.set(st.thiefId, { targetId: st.targetId, amount });
      if (!amount) reason = 'target-zero';
    }
    steals.push({ thiefId: st.thiefId, thiefName: thief.name, targetId: st.targetId, targetName: target.name,
      amount, success: amount > 0, reason });
  }
  // 3) Scores finaux de la question : base - volé + butin.
  const results = [];
  for (const p of game.players.values()) {
    const a = game.answers.get(p.id);
    const baseGained = base.get(p.id) || 0;
    const lost = stolenFrom.has(p.id) ? stolenFrom.get(p.id).amount : 0;
    const loot = stolenBy.has(p.id) ? stolenBy.get(p.id).amount : 0;
    const gained = baseGained - lost + loot;
    p.score += gained;
    p.roundThemePoints[q.themeId] = (p.roundThemePoints[q.themeId] || 0) + gained;
    results.push({ id: p.id, name: p.name, choice: a ? a.choice : null, correct: !!(a && a.choice === q.answer),
      gained, baseGained, stolenAmount: lost, lootAmount: loot,
      stolenByName: stolenFrom.has(p.id) && lost > 0 ? (game.players.get(stolenFrom.get(p.id).thiefId) || {}).name || null : null,
      stoleFromName: stolenBy.has(p.id) && loot > 0 ? (game.players.get(stolenBy.get(p.id).targetId) || {}).name || null : null,
      blocked: game.blockedNow.has(p.id),
      blockStatus: game.blockChallenges.has(p.id) ? game.blockChallenges.get(p.id).status : null,
      unblocked: game.blockChallenges.has(p.id) && game.blockChallenges.get(p.id).status === 'unblocked',
      blockedByName: game.blockedBy.has(p.id) ? (game.players.get(game.blockedBy.get(p.id)) || {}).name || null : null,
      doubled: game.doubleNow.has(p.id),
      familyRespondent: !!(q.live && p.id === q.live.respondentId),
      familyConcerned: isFamilyConcerned(game, p.id),
      familyAnecdoteConcerned: !!(q.familyAnecdote && q.familyAnecdote.concernedIds.includes(p.id)) });
  }
  game.lastReveal = { answer: q.answer, explanation: q.explanation, detail: q.detail || null, source: q.source || null, results, steals,
    family: familyRevealInfo(q) };
  if (!game.roundRecap) game.roundRecap = [];
  if (!game.roundRecap.some(x => x.number === game.qIndex + 1)) game.roundRecap.push({
    number: game.qIndex + 1, category: q.category, themeId: q.themeId, themeLabel: q.themeLabel,
    question: q.question, choices: q.choices, answer: q.answer, answerText: q.choices[q.answer],
    explanation: q.explanation, detail: q.detail || null, source: q.source || null, steals,
    image: q.image || null, imageUrl: q.image ? '/questions/' + encodeURIComponent(path.basename(String(q.image))) + '?v=3' : null, imageAlt: q.imageAlt || null,
    family: familyRevealInfo(q),
    results: results.map(r => ({ ...r, choiceText: r.choice === null ? null : q.choices[r.choice] }))
  });
  game.phase = 'reveal';
  broadcast(game, true);
  // Révélation commune, sans enchaînement automatique : l'hôte passe à la
  // question suivante quand tout le monde a lu l'explication et discuté.
}
function next(game) {
  clearTimeout(game.revealTimer);
  if (game.phase !== 'reveal') return;
  if (game.qIndex + 1 >= game.questions.length) {
    recordRound(game);
    game.phase = 'finished'; broadcast(game, true); return;
  }
  game.qIndex++; startQuestion(game);
}
function resetGame(game, notice = null) {
  clearTimeout(game.timer); clearTimeout(game.revealTimer);
  game.timer = null; game.revealTimer = null;
  for (const p of game.players.values()) { p.score = 0; p.jokers = freshJokers(); p.roundThemePoints = {}; }
  // Même code, mêmes joueurs et mêmes réglages : retour au lobby, repartir à zéro.
  game.phase = 'lobby'; game.qIndex = -1; game.questions = []; game.lastReveal = null; game.roundRecap = []; game.prize = null;
  game.answers = new Map(); game.doubleNow = new Set(); game.fiftyHidden = new Map(); game.steals = [];
  clearBlockChallenges(game);
  game.startedAt = 0; game.endsAt = 0; game.currentDuration = game.duration;
  game.notice = notice;
  broadcast(game);
}

function startRound(game) {
  if (game.phase !== 'lobby' && game.phase !== 'finished') return false;
  cleanupLobby(game);
  if (game.phase === 'finished') resetGame(game);
  for (const p of game.players.values()) { p.score = 0; p.jokers = freshJokers(); p.roundThemePoints = {}; }
  game.roundPlayerIds = new Set(game.players.keys());
  game.roundThemes = THEMES.filter(t => game.themes.includes(t.id)).map(t => ({ id: t.id, label: t.label, icon: t.icon }));
  game.roundRecorded = false;
  prepareQuestions(game); game.qIndex = 0; game.lastReveal = null; game.notice = null; game.roundRecap = []; game.prize = null;
  startQuestion(game);
  return true;
}
function stopRound(game, actorLabel = "l'hôte") {
  if (!['question','reveal','family-waiting'].includes(game.phase)) return false;
  resetGame(game, `⏹️ Partie arrêtée par ${actorLabel}. Retour au lobby : scores de la manche annulés (non comptabilisés dans le cumul de soirée), de nouveaux joueurs peuvent rejoindre avec le même lien ou le même code.`);
  return true;
}
function kickPlayer(game, target, actorLabel = "l'hôte") {
  if (!target || target.id === game.hostId) return false;
  const name = target.name;
  removePlayer(game, target);
  game.notice = '🚪 ' + name + ` a été retiré de la partie par ${actorLabel} (doublon ou inactif).`;
  const liveQ = currentFamilyLive(game);
  if (game.phase === 'family-waiting' && liveQ &&
      (!game.players.has(liveQ.live.respondentId) ||
       ![...game.players.values()].some(p => p.id !== liveQ.live.respondentId))) {
    skipFamilyQuestion(game, '⏭️ Question famille sautée : la personne qui devait donner la vraie réponse n’est plus là.');
    return name;
  }
  broadcast(game); maybeEarlyReveal(game);
  return name;
}

function json(req, res, status, obj) {
  if (typeof req === 'number') { obj = status; status = res; res = req; req = null; }
  const body = JSON.stringify(obj);
  const accept = String((req && req.headers && req.headers['accept-encoding']) || '');
  if (body.length > 4096 && /\bgzip\b/.test(accept)) {
    const gz = zlib.gzipSync(body);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding', 'Content-Length': gz.length });
    return res.end(gz);
  }
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', c => { data += c; if (data.length > 2000000) req.destroy(); });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}
function auth(game, body) {
  const p = game && game.players.get(body.playerId);
  if(p && p.token === body.token){p.lastSeenAt=Date.now();return p;}
  return null;
}
function playerByDevice(game,deviceId){const d=cleanDeviceId(deviceId);return d?[...game.players.values()].find(p=>p.deviceId===d)||null:null;}

let indexCache = null;
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html' || url.pathname === '/admin' || url.pathname === '/admin/')) {
      // Même application : / = famille (liste + rejoindre),
      // /admin ou ?admin=1 = administrateur (sans mot de passe pour l'instant).
      const file = path.join(ROOT, 'public', 'index.html');
      const mtime = fs.statSync(file).mtimeMs;
      if (!indexCache || indexCache.mtime !== mtime) {
        const html = fs.readFileSync(file);
        indexCache = { mtime, html, gz: zlib.gzipSync(html) };
      }
      if (/\bgzip\b/.test(String(req.headers['accept-encoding'] || ''))) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store, must-revalidate', 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding', 'Content-Length': indexCache.gz.length });
        return res.end(indexCache.gz);
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store, must-revalidate', 'Content-Length': indexCache.html.length }); return res.end(indexCache.html);
    }
    // PWA installable : manifest, service worker, icônes (public/, noms seuls)
    if (req.method === 'GET' && url.pathname === '/manifest.webmanifest') {
      const data = fs.readFileSync(path.join(ROOT, 'public', 'manifest.webmanifest'));
      res.writeHead(200, { 'Content-Type': 'application/manifest+json; charset=utf-8', 'Cache-Control': 'no-cache' }); return res.end(data);
    }
    if (req.method === 'GET' && url.pathname === '/admin-manifest.webmanifest') {
      // Même PWA, mais l'icône installée depuis /admin rouvre l'administration.
      const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'public', 'manifest.webmanifest'), 'utf8'));
      manifest.id = '/admin'; manifest.start_url = '/admin';
      manifest.name = 'Quiz de Noël — Administration'; manifest.short_name = 'Quiz Admin';
      const data = Buffer.from(JSON.stringify(manifest));
      res.writeHead(200, { 'Content-Type': 'application/manifest+json; charset=utf-8', 'Cache-Control': 'no-cache', 'Content-Length': data.length }); return res.end(data);
    }
    if (req.method === 'GET' && url.pathname === '/sw.js') {
      const data = fs.readFileSync(path.join(ROOT, 'public', 'sw.js'));
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache', 'Service-Worker-Allowed': '/' }); return res.end(data);
    }
    if (req.method === 'GET' && url.pathname.startsWith('/icons/')) {
      const file = path.basename(decodeURIComponent(url.pathname.slice('/icons/'.length)));
      const full = path.join(ROOT, 'public', 'icons', file);
      if (!/\.png$/i.test(file) || !fs.existsSync(full)) return json(req, res, 404, { error: 'Icône introuvable' });
      res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': fs.statSync(full).size, 'Cache-Control': 'public, max-age=86400' });
      return fs.createReadStream(full).pipe(res);
    }
    if (req.method === 'GET' && url.pathname.startsWith('/audio/')) {
      // Extraits personnels déposés dans public/audio/ (nom de fichier seul, pas de chemin)
      const file = path.basename(decodeURIComponent(url.pathname.slice('/audio/'.length)));
      const types = { '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.m4a': 'audio/mp4' };
      const type = types[path.extname(file).toLowerCase()];
      const full = path.join(ROOT, 'public', 'audio', file);
      if (!type || !fs.existsSync(full)) return json(req, res, 404, { error: 'Extrait audio introuvable' });
      const size = fs.statSync(full).size;
      const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
      if (range) {
        const start = range[1] ? Number(range[1]) : 0;
        const end = range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
        if (start > end || start >= size) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end(); }
        res.writeHead(206, { 'Content-Type': type, 'Content-Range': `bytes ${start}-${end}/${size}`,
          'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1, 'Cache-Control': 'public, max-age=3600' });
        return fs.createReadStream(full, { start, end }).pipe(res);
      }
      res.writeHead(200, { 'Content-Type': type, 'Content-Length': size, 'Accept-Ranges': 'bytes', 'Cache-Control': 'public, max-age=3600' });
      return fs.createReadStream(full).pipe(res);
    }
    if (req.method === 'GET' && url.pathname.startsWith('/famille/')) {
      // Photos de famille personnalisées (public/famille/, JPEG seul, pas de chemin)
      const file = path.basename(decodeURIComponent(url.pathname.slice('/famille/'.length)));
      const full = path.join(ROOT, 'public', 'famille', file);
      if (!/\.jpe?g$/i.test(file) || !fs.existsSync(full)) return json(req, res, 404, { error: 'Photo introuvable' });
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': fs.statSync(full).size, 'Cache-Control': 'public, max-age=86400' });
      return fs.createReadStream(full).pipe(res);
    }
    if (req.method === 'GET' && url.pathname.startsWith('/photos-libres/')) {
      // Décoration Noël uniquement : images libres créditées, JPEG seul.
      const file = path.basename(decodeURIComponent(url.pathname.slice('/photos-libres/'.length)));
      const full = path.join(ROOT, 'public', 'photos-libres', file);
      if (!/\.jpe?g$/i.test(file) || !fs.existsSync(full)) return json(req, res, 404, { error: 'Photo libre introuvable' });
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': fs.statSync(full).size, 'Cache-Control': 'public, max-age=86400' });
      return fs.createReadStream(full).pipe(res);
    }
    if (req.method === 'GET' && url.pathname.startsWith('/questions/')) {
      // Photos de questions du quiz uniquement (public/questions/, JPEG seul)
      const file = path.basename(decodeURIComponent(url.pathname.slice('/questions/'.length)));
      const full = path.join(ROOT, 'public', 'questions', file);
      if (!/\.jpe?g$/i.test(file) || !fs.existsSync(full)) return json(req, res, 404, { error: 'Photo de question introuvable' });
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Content-Length': fs.statSync(full).size, 'Cache-Control': 'public, max-age=86400' });
      return fs.createReadStream(full).pipe(res);
    }
    if (req.method === 'GET' && url.pathname === '/health') return json(req, res, 200, { ok: true, games: games.size, questions: ALL_QUESTIONS.length, fixedQuestions: ALL_QUESTIONS.length, familyLiveTemplates: FAMILY_LIVE_TEMPLATES.length, familyDynamic: true, familySpecialSubjects: FAMILY_SPECIAL_SUBJECTS.map(p=>p.name), themes: THEME_META });

    if (req.method === 'GET' && url.pathname === '/api/history') {
      // Historique complet avec récaps : chargé une fois par version par le
      // client (lobby, podium, liste), jamais dans le flux temps réel.
      return json(req, res, 200, { scoreHistory: scoreHistoryState(true) });
    }
    if (req.method === 'GET' && url.pathname === '/api/invite') {
      // Lien d'invitation : permet à la page de savoir si la partie existe et
      // si on peut encore la rejoindre, sans rien révéler d'autre.
      const game = games.get(String(url.searchParams.get('code') || '').toUpperCase());
      if (!game) return json(req, res, 404, { exists: false, error: 'Cette partie n\'existe plus (ou le code est faux). Demandez un nouveau lien à l\'hôte.' });
      const host = game.players.get(game.hostId);
      return json(req, res, 200, { exists: true, code: game.code, phase: game.phase,
        joinable: game.phase === 'lobby' && game.players.size < 30,
        players: game.players.size, hostName: host ? host.name : null });
    }

    if (req.method === 'GET' && url.pathname === '/api/games') {
      for (const g of games.values()) cleanupLobby(g);
      return json(req, res, 200, gamesListState());
    }
    if (req.method === 'GET' && url.pathname === '/api/games/events') {
      // Liste temps réel pour l'accueil famille et le tableau administrateur.
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.write(': connecté\n\n');
      gamesListClients.add(res);
      try { res.write(`data: ${JSON.stringify(gamesListState())}\n\n`); } catch (_) {}
      const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch (_) {} }, 25000);
      req.on('close', () => { clearInterval(ping); gamesListClients.delete(res); });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/events') {
      const game = games.get(String(url.searchParams.get('code') || '').toUpperCase());
      const player = auth(game, { playerId: url.searchParams.get('playerId'), token: url.searchParams.get('token') });
      if (!game || !player) return json(req, res, 404, { error: 'Partie ou joueur introuvable' });
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.write(': connecté\n\n');
      player.clients.add(res); player.connected = true; player.lastSeenAt=Date.now();
      sendEvent(player, game); broadcast(game);
      const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch (_) {} }, 25000);
      req.on('close', () => { clearInterval(ping); player.clients.delete(res); player.connected = player.clients.size > 0; player.lastSeenAt=Date.now(); broadcast(game); });
      return;
    }

    if (req.method === 'POST' && url.pathname.startsWith('/api/')) {
      const body = await readBody(req);
      if (url.pathname === '/api/create') {
        const { game, player } = makeGame(body.name, { duration: body.duration, count: body.count, themes: body.themes, deviceId: body.deviceId });
        broadcastGamesList(true);
        return json(req, res, 200, { code: game.code, playerId: player.id, token: player.token, state: publicState(game, player) });
      }
      // ---- Administration sans mot de passe (pour l'instant) ----
      // L'accès se fait par /admin ou ?admin=1. Ne pas partager ce lien :
      // toute personne qui l'ouvre peut administrer les parties.
      if (url.pathname === '/api/admin/create') {
        const { game, player } = makeGame(body.name, { duration: body.duration, count: body.count, themes: body.themes, deviceId: body.deviceId, adminCreated: true });
        broadcastGamesList(true);
        return json(req, res, 200, { code: game.code, playerId: player.id, token: player.token, admin: true, state: publicState(game, player) });
      }
      if (url.pathname === '/api/admin/prize-restock') {
        // Remet le stock des lots à plein (erreur de choix, nouvelle soirée)
        // sans toucher à l'historique ni aux parties.
        prizeStockUsed.clear();
        for (const g of games.values()) broadcast(g);
        return json(req, res, 200, { ok: true });
      }
      if (url.pathname === '/api/admin/reset-evening') {
        // Reset soirée global (admin, sans mot de passe pour l'instant) :
        // historique toutes parties + cumuls de chaque partie.
        scoreHistory.length = 0;
        touchScoreHistory();
        prizeStockUsed.clear();
        for (const g of games.values()) {
          g.history = [];
          for (const p of g.players.values()) { p.eveningTotal = 0; p.eveningThemePoints = {}; p.roundsPlayed = 0; }
          g.notice = '🧹 Historique et cumul de soirée remis à zéro par l\'administrateur.';
          broadcast(g);
        }
        broadcastGamesList(true);
        return json(req, res, 200, { ok: true, scoreHistory: scoreHistoryState(true) });
      }
      if (url.pathname === '/api/admin/restore-evening') {
        // Réinjection de la sauvegarde navigateur admin après un sommeil /
        // redémarrage Render : historique et palmarès seulement (les parties
        // et joueurs en cours, eux, ne survivent pas au redémarrage).
        const raw = body.scoreHistory && Array.isArray(body.scoreHistory.entries)
          ? body.scoreHistory.entries : body.entries;
        const restored = restoreScoreHistory(raw);
        if (!restored) return json(req, res, 400, { error: 'Sauvegarde illisible : JSON du palmarès attendu.' });
        return json(req, res, 200, { ok: true, restored: restored.length, scoreHistory: scoreHistoryState(true) });
      }
      if (url.pathname.startsWith('/api/admin/')) {
        const adminGame = games.get(String(body.code || '').toUpperCase());
        if (!adminGame) return json(req, res, 404, { error: 'Cette partie n\'existe plus (ou le code est faux).' });
        if (url.pathname === '/api/admin/start') {
          if (!startRound(adminGame)) return json(req, res, 409, { error: 'Partie déjà en cours : impossible de la démarrer une deuxième fois.' });
          return json(req, res, 200, { ok: true, code: adminGame.code, phase: adminGame.phase, players: adminGame.players.size });
        }
        if (url.pathname === '/api/admin/stop') {
          if (!stopRound(adminGame, "l'administrateur")) return json(req, res, 409, { error: 'Aucune manche en cours à arrêter.' });
          return json(req, res, 200, { ok: true, code: adminGame.code, phase: adminGame.phase });
        }
        if (url.pathname === '/api/admin/family-skip') {
          if (!skipFamilyQuestion(adminGame, '⏭️ Question famille sautée par l’administrateur.'))
            return json(req, res, 409, { error: 'Aucune question famille en attente à sauter.' });
          return json(req, res, 200, { ok: true, code: adminGame.code, phase: adminGame.phase });
        }
        if (url.pathname === '/api/admin/reset') {
          if (['question','reveal','family-waiting'].includes(adminGame.phase))
            return json(req, res, 409, { error: 'Manche en cours : arrêtez-la d\'abord pour revenir au lobby.' });
          resetGame(adminGame, '↩️ Retour au lobby par l\'administrateur : les inscriptions sont rouvertes, même code et même lien.');
          return json(req, res, 200, { ok: true, code: adminGame.code, phase: adminGame.phase });
        }
        if (url.pathname === '/api/admin/settings') {
          if (adminGame.phase !== 'lobby') return json(req, res, 409, { error: 'Réglages possibles uniquement avant le démarrage, dans le lobby.' });
          adminGame.themes = cleanThemes(body.themes);
          if ([10, 20, 30].includes(body.duration)) adminGame.duration = body.duration;
          adminGame.count = Math.max(1, Math.min(poolSizeFor(adminGame.themes), Number(body.count) || adminGame.count));
          broadcast(adminGame);
          return json(req, res, 200, { ok: true, themes: adminGame.themes, count: adminGame.count, duration: adminGame.duration });
        }
        if (url.pathname === '/api/admin/kick') {
          const target = adminGame.players.get(body.targetId);
          if (!target) return json(req, res, 404, { error: 'Joueur introuvable' });
          if (target.id === adminGame.hostId) return json(req, res, 409, { error: "L'hôte/administrateur ne peut pas être retiré ainsi ; supprimez la partie si besoin." });
          const kicked = kickPlayer(adminGame, target, "l'administrateur");
          return json(req, res, 200, { ok: true, kicked, players: adminGame.players.size });
        }
        if (url.pathname === '/api/admin/prize-state') {
          const host = adminGame.players.get(adminGame.hostId);
          return json(req, res, 200, { ok: true, code: adminGame.code,
            adminPrize: adminPrizeStateFor(adminGame, host) });
        }
        if (url.pathname === '/api/admin/prize-photo') {
          // Photo d'un lot du catalogue : écran administrateur uniquement
          // (même modèle sans mot de passe que le reste de /admin).
          const lot = prizeCatalog(adminGame.prize && adminGame.prize.chosenId)
            .find(l => l.id === String(body.prizeId || '')) || null;
          if (!lot || !lot.file) return json(req, res, 404, { error: 'Lot introuvable ou photo pas encore déposée.' });
          if (!servePrizePhoto(res, lot)) return json(req, res, 404, { error: 'Photo du lot introuvable' });
          return;
        }
        if (url.pathname === '/api/admin/prize-choose') {
          if (adminGame.phase !== 'finished' || !adminGame.prize)
            return json(req, res, 409, { error: 'Aucun lot à choisir : la manche n’est pas terminée.' });
          if (adminGame.prize.solvedIds.length)
            return json(req, res, 409, { error: 'Le lot mystère a déjà été trouvé : choix verrouillé.' });
          const lot = prizeById(body.prizeId);
          if (!lot || !lot.file)
            return json(req, res, 400, { error: 'Lot indisponible : déposez d’abord sa photo dans public/lot/.' });
          if (adminGame.prize.chosenId !== lot.id && prizeStockRemaining(lot.id) <= 0)
            return json(req, res, 409, { error: 'Lot épuisé : il n’en reste plus en stock.' });
          if (adminGame.prize.chosenId && adminGame.prize.chosenId !== lot.id)
            prizeStockUsed.set(adminGame.prize.chosenId,
              Math.max(0, (prizeStockUsed.get(adminGame.prize.chosenId) || 0) - 1));
          if (adminGame.prize.chosenId !== lot.id)
            prizeStockUsed.set(lot.id, (prizeStockUsed.get(lot.id) || 0) + 1);
          adminGame.prize.chosenId = lot.id;
          adminGame.prize.chosenAt = Date.now();
          broadcast(adminGame, true);
          const host = adminGame.players.get(adminGame.hostId);
          return json(req, res, 200, { ok: true, code: adminGame.code, chosenId: lot.id,
            adminPrize: adminPrizeStateFor(adminGame, host) });
        }
        if (url.pathname === '/api/admin/delete') {
          const code = adminGame.code;
          deleteGame(adminGame);
          return json(req, res, 200, { ok: true, deleted: code });
        }
        return json(req, res, 404, { error: 'Route administrateur inconnue' });
      }
      const game = games.get(String(body.code || '').toUpperCase());
      if (!game) return json(req, res, 404, { error: 'Cette partie n\'existe plus (ou le code est faux). Demandez un nouveau lien à l\'hôte.' });

      if (url.pathname === '/api/join') {
        // Reconnexion si playerId+token valides, sinon nouveau joueur (lobby uniquement)
        cleanupLobby(game);
        const existing = auth(game, body) || playerByDevice(game, body.deviceId);
        if (existing) { existing.lastSeenAt=Date.now(); broadcast(game); return json(req, res, 200, { code: game.code, playerId: existing.id, token: existing.token, rejoined: true, state: publicState(game, existing) }); }
        if (body.probe) return json(req, res, 404, { error: 'Aucun joueur connu sur cet appareil pour cette partie' });
        if (game.phase === 'finished') return json(req, res, 409, { error: 'Cette partie est terminée. Demandez à l\'hôte de relancer et de vous renvoyer le lien.' });
        if (game.phase !== 'lobby') return json(req, res, 409, { error: 'La partie a déjà commencé, on ne peut plus la rejoindre. Attendez la prochaine manche.' });
        if (game.players.size >= 30) return json(req, res, 409, { error: 'Partie complète (30 joueurs max)' });
        const player = newPlayer(body.name, body.deviceId, game);
        game.players.set(player.id, player); broadcast(game);
        return json(req, res, 200, { code: game.code, playerId: player.id, token: player.token, state: publicState(game, player) });
      }

      const player = auth(game, body);
      if (!player) return json(req, res, 401, { error: 'Joueur non reconnu, rejoignez la partie' });

      if (url.pathname === '/api/family-answer') {
        if (game.phase !== 'family-waiting') return json(req, res, 409, { error: 'Aucune question famille en attente de vraie réponse.' });
        const q = currentFamilyLive(game);
        if (!q) return json(req, res, 409, { error: 'Aucune question famille en cours.' });
        if (player.id !== q.live.respondentId)
          return json(req, res, 403, { error: 'Seule la personne concernée peut donner la vraie réponse. Les autres joueurs sont en attente.' });
        const built = buildFamilyChoices(q, body.answer);
        if (!built) return json(req, res, 400, { error: 'Réponse trop courte ou incompréhensible. ' + q.live.prompt });
        q.choices = built.choices; q.answer = built.answer; q.live.trueAnswer = built.trueAnswer;
        q.live.status = 'ready'; q.live.submittedAt = Date.now();
        q.explanation = 'La vraie réponse a été donnée en direct par ' + q.live.respondentName +
          (q.live.proxy ? ' pour ' + q.live.subjectName + (q.live.relation ? ' (' + q.live.relation + ')' : '') : '') +
          ' : ' + built.trueAnswer + '. ' + q.live.respondentName + ' ne marquait pas de point sur cette question.';
        q.detail = 'Questionnaire famille en direct : les autres joueurs étaient bloqués en attente pendant que ' +
          q.live.respondentName + ' saisissait la vraie réponse. Le jeu a ensuite généré trois fausses réponses plausibles, mélangées avec la vraie.';
        if (![...game.players.values()].some(p => p.id !== player.id)) {
          skipFamilyQuestion(game, '⏭️ Question famille sautée : il ne reste aucun autre joueur pour répondre.');
          return json(req, res, 200, { ok: true, skipped: true });
        }
        game.notice = null;
        beginTimedQuestion(game);
        return json(req, res, 200, { ok: true, choices: q.choices.length });
      }
      if (url.pathname === '/api/family-skip') {
        if (player.id !== game.hostId) return json(req, res, 403, { error: "Seul l'hôte/administrateur peut sauter une question famille en attente." });
        if (!skipFamilyQuestion(game, '⏭️ Question famille sautée par l’hôte.'))
          return json(req, res, 409, { error: 'Aucune question famille en attente à sauter.' });
        return json(req, res, 200, { ok: true, phase: game.phase });
      }
      if (url.pathname === '/api/prize-photo') {
        // Photo du lot CHOISI : gagnant authentifié uniquement, et seulement
        // après le choix de l'administrateur.
        const ps = prizeStateFor(game, player);
        if (!ps) return json(req, res, 403, { error: 'Le lot est réservé au gagnant de la manche.' });
        if (!ps.chosen) return json(req, res, 409, { error: 'L’administrateur n’a pas encore choisi votre lot.' });
        const lot = prizeById(ps.chosen.id);
        if (!lot || !servePrizePhoto(res, lot)) return json(req, res, 404, { error: 'Photo du lot introuvable' });
        return;
      }
      if (url.pathname === '/api/prize-answer') {
        const ps = prizeStateFor(game, player);
        if (!ps) return json(req, res, 403, { error: 'Le lot est réservé au gagnant de la manche.' });
        if (!ps.chosen || ps.chosen.kind !== 'mystery')
          return json(req, res, 409, { error: 'Aucune question mystère sur le lot choisi.' });
        const result = checkPrizeAnswer(prizeById(ps.chosen.id), body.answer);
        if (!result.correct)
          return json(req, res, 200, { ok: true, correct: false, hint: result.hint });
        if (!game.prize.solvedIds.includes(player.id)) game.prize.solvedIds.push(player.id);
        broadcast(game);
        return json(req, res, 200, { ok: true, correct: true,
          message: 'Le lot que vous avez gagné va vous être remis par papy Nicolas!' });
      }
      if (url.pathname === '/api/kick') {
        if (player.id !== game.hostId) return json(req, res, 403, { error: "Seul l'hôte peut expulser un joueur" });
        const target=game.players.get(body.targetId);
        if(!target) return json(req, res,404,{error:'Joueur introuvable'});
        if(target.id===game.hostId) return json(req, res,409,{error:"L'hôte ne peut pas s'expulser"});
        const name=kickPlayer(game,target,"l'hôte");
        return json(req, res,200,{ok:true,kicked:name,players:game.players.size});
      }
      if (url.pathname === '/api/leave') {
        if(player.id===game.hostId) return json(req, res,409,{error:"L'hôte ne peut pas quitter ainsi"});
        if(['question','reveal','family-waiting'].includes(game.phase)) return json(req, res,409,{error:'Quitter possible dans le lobby ou au podium'});
        removePlayer(game,player); broadcast(game);
        return json(req, res,200,{ok:true});
      }
      if (url.pathname === '/api/settings') {
        if (player.id !== game.hostId) return json(req, res, 403, { error: "Seul l'hôte peut régler la partie" });
        if (game.phase !== 'lobby') return json(req, res, 409, { error: 'Réglages possibles uniquement dans le lobby' });
        game.themes = cleanThemes(body.themes);
        if ([10, 20, 30].includes(body.duration)) game.duration = body.duration;
        game.count = Math.max(1, Math.min(poolSizeFor(game.themes), Number(body.count) || game.count));
        broadcast(game);
        return json(req, res, 200, { ok: true, themes: game.themes, count: game.count, duration: game.duration });
      }
      if (url.pathname === '/api/start') {
        if (player.id !== game.hostId) return json(req, res, 403, { error: "Seul l'hôte peut lancer" });
        if (!startRound(game)) return json(req, res, 409, { error: 'Partie déjà en cours' });
        return json(req, res, 200, { ok: true });
      }
      if (url.pathname === '/api/answer') {
        if (game.phase !== 'question') return json(req, res, 409, { error: 'Pas de question en cours' });
        if (Date.now() > game.endsAt + 250) return json(req, res, 409, { error: 'Temps écoulé' });
        if (game.blockedNow.has(player.id)) return json(req, res, 403, { error: 'Vous êtes bloqué sur cette question' });
        const liveAnswerQ = currentFamilyLive(game);
        if (liveAnswerQ && player.id === liveAnswerQ.live.respondentId)
          return json(req, res, 403, { error: 'C’est votre question famille : vous avez donné la vraie réponse, vous ne répondez pas et ne marquez pas de point sur celle-ci.' });
        if (isFamilyConcerned(game, player.id))
          return json(req, res, 403, { error: 'Cette anecdote famille parle de vous : vous ne répondez pas et ne marquez pas de point sur celle-ci.' });
        if (game.answers.has(player.id)) return json(req, res, 409, { error: 'Réponse déjà envoyée' });
        const choice = Number(body.choice);
        const qNow = game.questions[game.qIndex];
        if (!Number.isInteger(choice) || choice < 0 || choice >= qNow.choices.length) return json(req, res, 400, { error: 'Choix invalide' });
        game.answers.set(player.id, { choice, at: Date.now() });
        broadcast(game); maybeEarlyReveal(game);
        return json(req, res, 200, { ok: true });
      }
      if (url.pathname === '/api/joker') {
        const type = body.type;
        if (!['double', 'block', 'fifty', 'steal'].includes(type)) return json(req, res, 400, { error: 'Joker inconnu' });
        if (!player.jokers[type]) return json(req, res, 409, { error: type === 'block' ? 'Plus de blocage : les 2 blocages de la manche sont utilisés' : 'Joker déjà utilisé' });
        if (game.phase !== 'question') return json(req, res, 409, { error: 'Jokers utilisables pendant une question' });
        const liveJokerQ = currentFamilyLive(game);
        if (liveJokerQ && player.id === liveJokerQ.live.respondentId)
          return json(req, res, 403, { error: 'C’est votre question famille : pas de joker pour la personne qui a donné la vraie réponse, joker conservé.' });
        if (isFamilyConcerned(game, player.id))
          return json(req, res, 403, { error: 'Cette anecdote famille parle de vous : pas de joker sur cette question, joker conservé.' });
        if (Date.now() > game.endsAt + 250) return json(req, res, 409, { error: 'Temps écoulé : joker conservé' });
        // Bloquer et Voleur restent jouables après avoir répondu, tant que la
        // question est active et que la révélation n'a pas eu lieu.
        if (game.answers.has(player.id) && type !== 'block' && type !== 'steal') return json(req, res, 409, { error: 'Trop tard, vous avez déjà répondu' });
        if (type === 'double') {
          if (game.blockedNow.has(player.id)) return json(req, res, 403, { error: 'Vous êtes bloqué' });
          game.doubleNow.add(player.id);
        } else if (type === 'fifty') {
          if (game.blockedNow.has(player.id)) return json(req, res, 403, { error: 'Vous êtes bloqué' });
          const q = game.questions[game.qIndex];
          if (q.choices.length <= 2) return json(req, res, 409, { error: '50/50 impossible sur une question Vrai ou faux (2 choix) : joker conservé' });
          const wrong = shuffle(q.choices.map((_, i) => i).filter(i => i !== q.answer)).slice(0, 2);
          game.fiftyHidden.set(player.id, wrong);
        } else if (type === 'block') {
          // Bloquer agit immédiatement sur la question EN COURS, uniquement
          // pendant ses 10 premières secondes (toute la question si elle dure
          // moins ; Vrai ou faux dure 12 s, fenêtre 10 s), le temps de la lire et de repérer
          // qui est fort sur ce sujet. Jamais de report sur la question suivante.
          const windowSeconds = Math.min(10, game.currentDuration || game.duration);
          if (Date.now() > game.startedAt + windowSeconds * 1000)
            return json(req, res, 409, { error: `Trop tard pour bloquer : le délai de ${windowSeconds} secondes après le début de la question est dépassé. Joker conservé.` });
          const target = game.players.get(body.targetId);
          if (!target || target.id === player.id) return json(req, res, 400, { error: 'Choisissez un adversaire' });
          if (liveJokerQ && target.id === liveJokerQ.live.respondentId)
            return json(req, res, 409, { error: target.name + ' a donné la vraie réponse à cette question famille et ne marque pas de point : impossible de le bloquer, joker conservé.' });
          if (isFamilyConcerned(game, target.id))
            return json(req, res, 409, { error: 'Cette anecdote famille parle de ' + target.name + ', qui ne joue pas et ne marque pas de point sur cette question : impossible de le bloquer, joker conservé.' });
          if (game.answers.has(target.id))
            return json(req, res, 409, { error: `${target.name} a déjà répondu à cette question : trop tard pour le bloquer, joker conservé. Choisissez un autre adversaire.` });
          if (game.blockedNow.has(target.id))
            return json(req, res, 409, { error: `${target.name} est déjà bloqué sur cette question par ${(game.players.get(game.blockedBy.get(target.id)) || {}).name || 'un adversaire'} : joker conservé.` });
          game.blockedNow.add(target.id);
          game.blockedBy.set(target.id, player.id);
          const mini = UNBLOCK_QUESTIONS[Math.floor(Math.random() * UNBLOCK_QUESTIONS.length)];
          const challenge = { blockerId: player.id, question: mini.question, answer: mini.answer,
            status: 'photo', attempted: false, blockedAt: Date.now(), availableAt: Date.now() + BLOCK_PHOTO_MS, timer: null };
          challenge.timer = setTimeout(() => {
            if (game.phase === 'question' && game.blockChallenges.get(target.id) === challenge && challenge.status === 'photo') {
              challenge.status = 'pending'; broadcast(game);
            }
          }, BLOCK_PHOTO_MS);
          game.blockChallenges.set(target.id, challenge);
          player.jokers.block -= 1;
          broadcast(game); maybeEarlyReveal(game);
          return json(req, res, 200, { ok: true, blockedNow: true, targetId: target.id, targetName: target.name, blocksLeft: player.jokers.block });
        } else if (type === 'steal') {
          // 🥷 Voleur de points, 1 fois par manche : cible choisie en SECRET
          // pendant la question (avant ou après sa réponse, tant que la
          // révélation n'a pas eu lieu). Ni la cible ni les autres ne voient
          // rien : aucun état public ne le mentionne avant la révélation, où
          // les points gagnés par la cible sur cette question sont transférés
          // au voleur. Premier voleur sur une cible = tout le butin.
          if (game.blockedNow.has(player.id)) return json(req, res, 403, { error: 'Vous êtes bloqué : joker conservé' });
          const target = game.players.get(body.targetId);
          if (!target || target.id === player.id) return json(req, res, 400, { error: 'Choisissez un adversaire à voler' });
          if (liveJokerQ && target.id === liveJokerQ.live.respondentId)
            return json(req, res, 409, { error: target.name + ' a donné la vraie réponse à cette question famille et ne marque pas de point : vol impossible, joker conservé.' });
          if (isFamilyConcerned(game, target.id))
            return json(req, res, 409, { error: 'Cette anecdote famille parle de ' + target.name + ', qui ne joue pas et ne marque pas de point sur cette question : vol impossible, joker conservé.' });
          game.steals.push({ thiefId: player.id, targetId: target.id, at: Date.now() });
          player.jokers.steal = false;
          // Broadcast nécessaire pour que le voleur voie sa confirmation ;
          // l'état des autres ne contient aucune trace du vol.
          broadcast(game);
          return json(req, res, 200, { ok: true, stealArmed: true, targetId: target.id, targetName: target.name });
        }
        player.jokers[type] = false;
        broadcast(game);
        return json(req, res, 200, { ok: true });
      }
      if (url.pathname === '/api/unblock-answer') {
        if (game.phase !== 'question') return json(req, res, 409, { error: 'Trop tard : la question principale est terminée' });
        if (Date.now() > game.endsAt + 250) return json(req, res, 409, { error: 'Trop tard : le temps de la question principale est écoulé' });
        const ch = game.blockChallenges.get(player.id);
        if (!ch || !game.blockedNow.has(player.id)) return json(req, res, 409, { error: 'Vous n’êtes pas bloqué sur cette question' });
        if (ch.attempted || ch.status === 'failed') return json(req, res, 409, { error: 'Mini-question déjà tentée : un seul essai, vous restez bloqué jusqu’à la révélation' });
        if (ch.status === 'photo' || Date.now() < ch.availableAt) return json(req, res, 409, { error: 'Regardez encore la photo quelques secondes avant la mini-question' });
        if (typeof body.answer !== 'boolean') return json(req, res, 400, { error: 'Répondez par oui ou par non' });
        ch.attempted = true; clearTimeout(ch.timer);
        if (body.answer === ch.answer) {
          ch.status = 'unblocked'; game.blockedNow.delete(player.id);
          broadcast(game);
          return json(req, res, 200, { ok: true, unblocked: true, remainingMs: Math.max(0, game.endsAt - Date.now()) });
        }
        ch.status = 'failed'; broadcast(game); maybeEarlyReveal(game);
        return json(req, res, 200, { ok: true, unblocked: false, remainingMs: Math.max(0, game.endsAt - Date.now()) });
      }
      if (url.pathname === '/api/next') {
        if (player.id !== game.hostId) return json(req, res, 403, { error: "Seul l'hôte peut continuer" });
        if (game.phase === 'family-waiting') {
          const waitingQ = currentFamilyLive(game);
          return json(req, res, 409, { error: 'Question famille en attente : ' +
            (waitingQ ? waitingQ.live.respondentName : 'la personne concernée') +
            ' doit d’abord valider sa vraie réponse. Les autres joueurs sont bloqués et le minuteur n’a pas démarré.' });
        }
        if (game.phase !== 'reveal') return json(req, res, 409, { error: 'Question suivante possible seulement après la révélation.' });
        next(game); return json(req, res, 200, { ok: true, phase: game.phase });
      }
      if (url.pathname === '/api/stop') {
        if (player.id !== game.hostId) return json(req, res, 403, { error: "Seul l'hôte peut arrêter la partie" });
        if (!stopRound(game, "l'hôte")) return json(req, res, 409, { error: 'Aucune partie en cours à arrêter' });
        return json(req, res, 200, { ok: true, code: game.code, phase: game.phase });
      }
      if (url.pathname === '/api/reset-evening') {
        if (player.id !== game.hostId) return json(req, res, 403, { error: "Seul l'hôte peut remettre les compteurs de soirée à zéro" });
        if (game.phase !== 'lobby' && game.phase !== 'finished') return json(req, res, 409, { error: 'Remise à zéro de la soirée possible uniquement dans le lobby ou au podium' });
        game.history = [];
        for (let i = scoreHistory.length - 1; i >= 0; i--) if (scoreHistory[i].code === game.code) scoreHistory.splice(i, 1);
        touchScoreHistory();
        game.seenQids = new Set(); game.lastRoundQids = new Set(); game.currentRoundQids = new Set();
        for (const p of game.players.values()) { p.eveningTotal = 0; p.eveningThemePoints = {}; p.roundsPlayed = 0; }
        game.notice = '🧹 Compteurs de soirée remis à zéro par l\'hôte.';
        broadcast(game);
        return json(req, res, 200, { ok: true });
      }
      if (url.pathname === '/api/reset') {
        if (player.id !== game.hostId) return json(req, res, 403, { error: "Seul l'hôte peut relancer" });
        resetGame(game); return json(req, res, 200, { ok: true });
      }
      return json(req, res, 404, { error: 'Route inconnue' });
    }
    json(req, res, 404, { error: 'Introuvable' });
  } catch (e) {
    console.error(e);
    json(req, res, 500, { error: 'Erreur serveur' });
  }
});

server.listen(PORT, '0.0.0.0', () => console.log(`Jeu quiz Noël sur http://0.0.0.0:${PORT} (${ALL_QUESTIONS.length} questions fixes, ${THEMES.length} thèmes, famille en direct ${FAMILY_LIVE_TEMPLATES.length} modèles)`));
