function FormattedText({ text }) {
    const parts = String(text ?? '').split('**');

    return (
        <>
            {parts.map((part, index) =>
                index % 2 === 1 ? (
                    <strong key={index}>{part}</strong>
                ) : (
                    <span key={index}>{part}</span>
                )
            )}
        </>
    );
}

export default FormattedText;
