require "test_helper"

class CrudOnlyTest < ActionDispatch::IntegrationTest
  test "CRUD-only mode saves and updates books without external embedding jobs" do
    previous = ENV["ENABLE_EMBEDDINGS"]
    ENV["ENABLE_EMBEDDINGS"] = "false"
    post admin_path, params: { session: { username: users(:librarian).name, password: "foobar123!" } }
    assert_no_enqueued_jobs only: EmbedBookJob do
      assert_difference "Book.count", 1 do
        post book_path, params: { owner: "local owner", title: "a local library book", author: "local author", genres: "fiction" }
      end
      assert_redirected_to books_path
      book = Book.find_by!(title: "a local library book")
      put book_edit_path, params: { id: book.id, book: { title: "an updated local book", owner: "local owner", author: "local author", genres: "fiction" } }
      assert_redirected_to books_path
      assert_equal "an updated local book", book.reload.title
      assert_nil book.book_embedding
    end
  ensure
    ENV["ENABLE_EMBEDDINGS"] = previous
  end
end
