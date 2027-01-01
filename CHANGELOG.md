# Changements

## 1.0.3
- Station vidée par le producteur (années, valeurs ou période de référence perdues) : elle garde sa copie précédente et les autres stations avancent. Avant, la perte passait, ou bloquait tout l'import.
- API : `refused_stations`, dans `/api/v1/meta`, donne ces stations et la date de leur dernière vérification acceptée.
- Page : seule la station refusée garde son ancienne date, et elle le dit.
- Import : `--accept` prend une station refusée, si le producteur a vraiment retiré ces valeurs. Une station sans aucune valeur garde sa copie.
- Import : un seul à la fois, retour en arrière compris. Le second s'arrête aussitôt et le dit.
- Import : une station sans valeur de 1991 à 2020 n'arrête plus tout.

## 1.0.2
- Liens partagés : image d'aperçu en français et en anglais, avec le vrai profil du Doubs en 2022.
- Moteurs de recherche : plan de site et données structurées, avec la source et sa licence.
- Pied de page : l'auteur du projet.

## 1.0.1
- Méthode : le choix des 26 stations est décrit en entier, en français et en anglais. La phrase « aucune station de la Seine ne remplissait ces critères » était fausse : plusieurs ont une série presque complète, mais le choix garde une station par région, et ses stations à grand bassin n'ont pas assez de mesures. Aucune station ni donnée ne change.

## 1.0.0
- Import des débits journaliers de Hub'Eau, seuils sur deux périodes de référence et API.
- Interface en français et en anglais : phrase, profil de l'année, cette date année après année, paysage de toutes les années en 3D et sa vue 2D sans WebGL, tableaux, CSV, lien partagé, constats et méthode.
