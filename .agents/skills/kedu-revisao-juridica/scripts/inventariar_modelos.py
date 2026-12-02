"""Inventário local somente leitura; não comprova homologação jurídica."""
import argparse
import hashlib
import json
from pathlib import Path


def inventory(project):
    project = Path(project).resolve(strict=True)
    folder = (project / 'templates' / 'official').resolve(strict=True)
    catalog = json.loads((folder / 'catalog.json').read_text(encoding='utf-8'))
    rows = []
    for item in catalog:
        path = (folder / item['file']).resolve()
        if not path.is_relative_to(folder):
            raise ValueError('Arquivo fora do diretório de modelos: ' + item['file'])
        actual = hashlib.sha256(path.read_bytes()).hexdigest() if path.is_file() else None
        expected = item.get('templateSha256')
        rows.append({
            'id': item['id'], 'name': item['name'], 'type': item['type'],
            'subtype': item.get('subtype', ''), 'modality': item.get('modality', ''),
            'file': str(path), 'catalog_hash': expected, 'actual_hash': actual,
            'matches_catalog': bool(actual and expected and actual == expected),
            'homologation': 'not_verified',
        })
    return {'project': str(project), 'database_accessed': False,
            'external_services_called': False, 'files_modified': False,
            'models': rows}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--project', required=True, help='Raiz do projeto Kedu')
    args = parser.parse_args()
    try:
        result = inventory(args.project)
    except (OSError, ValueError, KeyError, TypeError) as exc:
        parser.exit(2, 'Inventário inconclusivo: ' + str(exc) + '\n')
    print(json.dumps(result, ensure_ascii=False, indent=2))
    if not all(row['matches_catalog'] for row in result['models']):
        raise SystemExit(2)
