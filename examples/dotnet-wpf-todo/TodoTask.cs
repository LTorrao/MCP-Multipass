namespace McpMultipass.WpfTodo;

public sealed class TodoTask
{
    public string Id { get; set; } = Guid.NewGuid().ToString("N");
    public string? RemoteId { get; set; }
    public string Title { get; set; } = "";
    public string Notes { get; set; } = "";
    public bool Done { get; set; }
    public string CreatedAt { get; set; } = DateTimeOffset.UtcNow.ToString("O");
    public bool Dirty { get; set; }
}
