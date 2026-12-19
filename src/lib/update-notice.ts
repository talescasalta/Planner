export function isImportPage(path: string) {
	return /^\/app\/(imports|investments\/(import|exterior|funds))(\/|$)/.test(
		path
	);
}

export function isEditing(control: {
	form?: { method: string } | null;
	type?: string;
	isContentEditable?: boolean;
}) {
	return (
		control.form?.method.toLowerCase() === 'post' ||
		control.type === 'file' ||
		control.isContentEditable === true
	);
}
